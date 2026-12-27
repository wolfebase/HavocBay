/**
 * S2022 - Skyway Tow Tug: weight on a rope, downhill.
 * Skyway Link shoulder (12 m off the highway lanes) at the 955,-630 junction end.
 * The fun is weight on a rope going downhill: the load drags the truck back
 * uphill, so you drive forwards with the brake feathered and let the grade
 * pull the load instead of flooring it. Tow the load 80 m to the junction
 * in 4 minutes: PAY.big. Slack rope or a roll-back costs 10 s. 11:00-19:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Skyway Link end segment (920,-616) -> (955,-630): travel runs back down the Link.
const DX = -0.9415, DZ = 0.3369;              // unit direction of travel (downhill, to the junction)
const PX = -DZ, PZ = DX;                     // perpendicular, toward the shoulder
const YAW = Math.atan2(DX, DZ);
const BACK = 28;                             // clear of the Bayline Ring, which runs through the junction (the truck stood in its lane)
const SX = 955 + DX * BACK + PX * 12, SZ = -630 + DZ * BACK + PZ * 12;   // shoulder start, 12 m off the lanes
const DIST = 80;
const GX = SX + DX * DIST, GZ = SZ + DZ * DIST;   // junction goal on the shoulder
const ROPE = 7, TIME_LIMIT = 240, NEAR = 300;
const OPEN_FROM = 11, OPEN_TO = 19;
const TRUCK_KIND = 'truck' in VEHICLE_SPECS ? 'truck' : ('truck-flat' in VEHICLE_SPECS ? 'truck-flat' : ('van' in VEHICLE_SPECS ? 'van' : 'sedan'));

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const _v = new THREE.Vector3();
const _f = { x: 0, y: 0, z: 0 }, _p = { x: 0, y: 0, z: 0 };

export class SkywayTowTug implements System {
  static anchor = { x: 955, z: -630, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 0;
  private active = false;
  private timeLeft = TIME_LIMIT;
  private truck: Vehicle | null = null;
  private loadMesh: THREE.Mesh | null = null;
  private loadGeo: THREE.BufferGeometry | null = null;
  private ropeLine: THREE.Line | null = null;
  private ropeGeo: THREE.BufferGeometry | null = null;
  private startRing!: InstHandle;
  private goalRing!: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  // load state (kinematic, like AirstripTowTug: cheap and stable)
  private lx = SX - DX * 9;
  private lz = SZ - DZ * 9;
  private lyaw = YAW;
  private lvx = 0;
  private lvz = 0;
  private vyaw = 0;
  private bestProg = 0;
  private slackT = 0;
  private slackCd = 0;
  private rollCd = 0;
  private halfDone = false;
  private grade = 0.5;
  private gradeAcc = 0;

  constructor(private game: Game) {
    (game as any).skywayTowTug = this;
    this.group.name = 'skyway-tow-tug';
    try { const y = game.city.heightAt(SX, SZ); if (Number.isFinite(y)) this.base = y; } catch { /* ground level */ }
    this.buildStrip();
    this.buildLoad();
    this.buildRope();
    props.add(this.group, 'gantry', { x: SX, z: SZ, rotY: YAW, text: 'SKYWAY TOW', color: 0xffb020 });
    props.add(this.group, 'neon', { x: SX + PX * 4, y: this.base + 3.4, z: SZ + PZ * 4, text: 'TOW', color: 0xffb020 });
    props.add(this.group, 'crates', { x: SX - DX * 3 + PX * 7, z: SZ - DZ * 3 + PZ * 7, rotY: 0.3, color: 0xd8a03c });
    props.add(this.group, 'crates', { x: GX + DX * 3 + PX * 7, z: GZ + DZ * 3 + PZ * 7, rotY: -0.2, color: 0xd8a03c });
    props.add(this.group, 'barrels', { x: SX + PX * 7, z: SZ + PZ * 7, rotY: 0.1, color: 0x2f7ad8 });
    props.add(this.group, 'lamp', { x: SX + PX * 4, z: SZ + PZ * 4, color: 0xffd98a });
    for (let i = 1; i < 4; i++) {
      const cx = SX + DX * DIST * i / 4 + PX * 6.5, cz = SZ + DZ * DIST * i / 4 + PZ * 6.5;
      props.add(this.group, 'cones', { x: cx, z: cz, rotY: YAW, color: 0xff8a1e });
    }
    this.startRing = inst.add('ring', { x: SX, y: this.base + 0.06, z: SZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.goalRing = inst.add('ring', { x: GX, y: this.base + 0.06, z: GZ, scale: 5, color: 0x3cdc5a, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.spawnTruck();
  }

  debug() {
    return { active: this.active, visible: this.group.visible, progress: Math.round(Math.max(0, this.progress())), timeLeft: Math.round(Math.max(0, this.timeLeft)), grade: +this.grade.toFixed(2), open: this.open(), truck: !!this.truck };
  }
  busy(): boolean { return this.active; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private progress(): number { return (this.lx - SX) * DX + (this.lz - SZ) * DZ; }

  private buildStrip() {
    const b = this.base;
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(2.4, 0.12, DIST + 24), SX + DX * (DIST / 2 - 4), b + 0.06, SZ + DZ * (DIST / 2 - 4), 0, YAW, 0, 0x8f9094),
      part(new THREE.BoxGeometry(0.7, 0.05, DIST + 24), SX + DX * (DIST / 2 - 4), b + 0.13, SZ + DZ * (DIST / 2 - 4), 0, YAW, 0, 0xffd23f),
      part(new THREE.BoxGeometry(2, 0.05, 2.4), SX, b + 0.13, SZ, 0, YAW, 0, 0x3cdc5a),
      part(new THREE.BoxGeometry(2, 0.05, 2.4), GX, b + 0.13, GZ, 0, YAW, 0, 0x3cdc5a),
    ];
    for (let i = 0; i < 10; i++) parts.push(part(new THREE.BoxGeometry(0.7, 0.05, 1.4), SX + DX * 8 + i * 8, b + 0.13, SZ + DZ * 8 + i * 8, 0, YAW, 0, 0xd8d8d8));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLoad() {
    // heavy flatbed trailer with a container: chassis, deck, box, straps, wheels, beacon
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(2.4, 0.35, 8.6), 0, 0.85, 0, 0, 0, 0, 0x3a3d42),
      part(new THREE.BoxGeometry(2.2, 1.5, 6.6), 0, 1.8, -0.4, 0, 0, 0, 0xd8622a),
      part(new THREE.BoxGeometry(2.3, 0.18, 6.8), 0, 2.6, -0.4, 0, 0, 0, 0x8a3a12),
      part(new THREE.BoxGeometry(2.42, 0.12, 0.5), 0, 1.8, 2.4, 0, 0, 0, 0x222222),
      part(new THREE.BoxGeometry(2.42, 0.12, 0.5), 0, 1.8, -3.2, 0, 0, 0, 0x222222),
      part(new THREE.BoxGeometry(1.4, 0.3, 1.8), 0, 1.1, 4.6, 0, 0, 0, 0x555a60),
      part(new THREE.BoxGeometry(0.3, 0.5, 0.3), 0, 2.9, -0.4, 0, 0, 0, 0xffd23f),
    ];
    for (const sx of [-1, 1]) for (const wz of [2.6, -2.8]) {
      parts.push(part(new THREE.CylinderGeometry(0.52, 0.52, 0.35, 12), sx * 1.15, 0.52, wz, 0, 0, Math.PI / 2, 0x15171a));
      parts.push(part(new THREE.CylinderGeometry(0.2, 0.2, 0.38, 8), sx * 1.15, 0.52, wz, 0, 0, Math.PI / 2, 0x8a8f96));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.loadGeo = geo;
    this.loadMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    this.loadMesh.castShadow = false; this.loadMesh.receiveShadow = true;
    this.syncLoad();
    this.group.add(this.loadMesh);
  }

  private buildRope() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3));
    this.ropeGeo = geo;
    this.ropeLine = new THREE.Line(geo, mats.uniqueBasic({ color: 0x2b2b2b }));
    this.ropeLine.frustumCulled = false;
    this.group.add(this.ropeLine);
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      this.truck = this.game.spawnVehicle(TRUCK_KIND, new THREE.Vector3(SX, this.base + 1, SZ), YAW, 0xffb020);
      this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }
  private resetTruck() {
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null; this.spawnTruck();
  }
  private resetLoad() {
    this.lx = SX - DX * 9; this.lz = SZ - DZ * 9; this.lyaw = YAW;
    this.lvx = 0; this.lvz = 0; this.vyaw = 0; this.bestProg = 0; this.slackT = 0; this.halfDone = false;
    this.syncLoad();
  }
  private syncLoad() {
    if (!this.loadMesh) return;
    this.loadMesh.position.set(this.lx, this.base, this.lz);
    this.loadMesh.rotation.y = this.lyaw;
  }
  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(this.lx, this.base + 1, this.lz) }); } catch { /* no audio */ }
  }

  private start() {
    if (this.active) return;
    if (!this.open()) { this.game.hud.toast('SKYWAY CLOSED', 'Tow runs 11:00 to 19:00'); return; }
    if (!this.truck || this.truck.destroyed) this.spawnTruck();
    if (!this.truck) return;
    this.active = true; this.timeLeft = TIME_LIMIT; this.resetLoad();
    this.game.bus.emit('mission', { kind: 'start', id: 'skyway-tow-tug', text: 'Tow the load 80 m to the junction' });
    this.game.hud.toast('TOW STARTED', `Feather the brake - grade does the work, pays ${PAY.big} dollars`);
    this.sound('confirmation_001.ogg');
  }
  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'skyway-tow-tug' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'skyway tow' });
      this.game.hud.toast('LOAD AT THE JUNCTION', `+${PAY.big} dollars - nice feathering`);
      this.sound('bong_001.ogg', 0.7);
    } else this.game.hud.toast('TOW ENDED', why);
    this.resetLoad();
    if (this.truck && this.game.player.vehicle !== this.truck) this.resetTruck();
  }
  private penalty(sec: number, big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - sec);
    this.game.hud.toast(big, `${small} -${sec} s`);
    this.sound('back_001.ogg');
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.slackCd > 0) this.slackCd -= d;
    if (this.rollCd > 0) this.rollCd -= d;
    const p = this.game.player.position;
    const truck = this.truck && !this.truck.destroyed ? this.truck : null;
    const nearTruck = truck ? (p.x - truck.position.x) ** 2 + (p.z - truck.position.z) ** 2 < 49 : false;
    const nearLoad = (p.x - this.lx) ** 2 + (p.z - this.lz) ** 2 < 49;
    const driver = !!truck && this.game.player.vehicle === truck;
    if (!this.disposed && !this.game.dead && this.open()) {
      if (!this.active && (nearTruck || nearLoad)) {
        (this.game as any).interact?.offer({ id: 'skyway-tow-start', x: SX, y: this.base + 1, z: SZ, r: 7, priority: 3, vehicleOk: true, label: `Tow the load 80 m - ${PAY.big} dollars`, act: () => this.start() });
      } else if (this.active && nearLoad && !driver) {
        (this.game as any).interact?.offer({ id: 'skyway-tow-stop', x: this.lx, y: this.base + 1, z: this.lz, r: 6, priority: 2, label: 'End the tow', act: () => this.finish(false, 'Tow called off') });
      }
    }
    if (this.open() && !this.game.dead) {
      if (this.active) { this.blip.x = GX; this.blip.z = GZ; this.blip.color = '#3cdc5a'; }
      else { this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#ffd23f'; }
      this.game.frameBlips.push(this.blip);
    }
    if (this.active) {
      const left = Math.max(0, Math.ceil(this.timeLeft));
      const prog = Math.max(0, Math.round(this.progress()));
      const st = driver ? (truck!.braking ? 'FEATHER BRAKE - LET IT PULL' : 'FEATHER THE BRAKE') : 'GET IN THE TRUCK';
      this.setHud(`TOW ${prog}/80 m - ${left}s - ${st}`);
    } else if (this.open() && (nearTruck || nearLoad)) this.setHud(`SKYWAY TOW - 80 m downhill - ${PAY.big} dollars`);
    else this.setHud('');
    if (!this.active && !truck && this.game.player.vehicle !== this.truck) this.spawnTruck();
    this.updateRopeLine();
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active) return;
    const d = Math.min(dt, 0.05);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Time up - the load is still on the shoulder'); return; }
    if (!this.open()) { this.finish(false, 'The Skyway closed'); return; }
    const truck = this.truck && !this.truck.destroyed ? this.truck : null;
    if (!truck) { this.finish(false, 'The truck is gone'); return; }
    // grade check: 10 Hz, only while the player drives the truck
    if (this.game.player.vehicle === truck) {
      this.gradeAcc += d;
      if (this.gradeAcc >= 0.1) {
        this.gradeAcc = 0;
        try {
          const drop = this.game.city.heightAt(this.lx, this.lz) - this.game.city.heightAt(truck.position.x, truck.position.z);
          this.grade = Math.max(0.25, Math.min(1, 0.35 + drop * 0.12));
        } catch { /* keep last grade */ }
      }
    }
    const f = truck.forward(_v);
    const hx = truck.position.x + f.x * 2.4, hz = truck.position.z + f.z * 2.4;
    const bx = this.lx + Math.sin(this.lyaw) * 4.8, bz = this.lz + Math.cos(this.lyaw) * 4.8;
    const dx = hx - bx, dz = hz - bz;
    const dist = Math.hypot(dx, dz) || 0.001;
    const taut = dist > ROPE;
    if (taut) {
      this.slackT = 0;
      const ux = dx / dist, uz = dz / dist;
      const stretch = dist - ROPE;
      const along = truck.body.linvel().x * ux + truck.body.linvel().z * uz;
      // grade pulls the load downhill (d); the rope pulls it toward the truck
      const pull = Math.min(4.6, 1.5 * stretch + Math.max(0, along) * 0.55 + this.grade * 2.0);
      this.lvx += (ux * pull + DX * this.grade * 1.6 - this.lvx * 0.9) * d * 1.6;
      this.lvz += (uz * pull + DZ * this.grade * 1.6 - this.lvz * 0.9) * d * 1.6;
      // the load drags the truck backwards (uphill, toward the load)
      const drag = 2400 + stretch * 900 + this.grade * 1400;
      _f.x = -ux * drag * d; _f.y = 0; _f.z = -uz * drag * d;
      _p.x = hx; _p.y = truck.position.y + 1; _p.z = hz;
      try { truck.body.wakeUp(); truck.body.applyImpulse(_f, true); } catch { /* body gone */ }
      const err = Math.atan2(dx, dz) - this.lyaw;
      this.vyaw += (err * 2.2 - this.vyaw * 2.4) * d;
    } else {
      // slack rope pulls nothing; the load coasts on the grade, the truck is free
      this.slackT += d;
      this.lvx += (DX * this.grade * 0.7 - this.lvx * 1.2) * d;
      this.lvz += (DZ * this.grade * 0.7 - this.lvz * 1.2) * d;
      this.vyaw += ((YAW - this.lyaw) * 0.8 - this.vyaw * 2) * d;
      if (this.slackT > 1.2 && this.slackCd <= 0) {
        this.slackCd = 8; this.slackT = 0;
        this.penalty(10, 'ROPE SLACK', 'Close the gap before the load runs away');
      }
    }
    this.lx += this.lvx * d; this.lz += this.lvz * d; this.lyaw += this.vyaw * d;
    // keep the load on the shoulder corridor, not in the lanes or the field
    const relX = this.lx - SX, relZ = this.lz - SZ;
    const along = relX * DX + relZ * DZ;
    const perp = relX * PX + relZ * PZ;
    const cl = Math.max(-9, Math.min(DIST + 6, along));
    const cp = Math.max(-6, Math.min(6, perp));
    this.lx = SX + DX * cl + PX * cp; this.lz = SZ + DZ * cl + PZ * cp;
    this.syncLoad();
    const prog = this.progress();
    if (prog > this.bestProg) this.bestProg = prog;
    else if (this.bestProg - prog > 2 && this.rollCd <= 0) {
      this.rollCd = 8; this.bestProg = prog;
      this.penalty(10, 'ROLL-BACK', 'The load rolled you back uphill');
    }
    if (!this.halfDone && prog >= 40) { this.halfDone = true; this.game.hud.toast('HALFWAY', '40 m down - keep feathering'); }
    if (prog >= DIST) this.finish(true, '');
  }

  private updateRopeLine() {
    const line = this.ropeLine, geo = this.ropeGeo;
    if (!line || !geo) return;
    const truck = this.truck && !this.truck.destroyed ? this.truck : null;
    line.visible = this.active && !!truck;
    if (!line.visible) return;
    const f = truck!.forward(_v);
    const ax = truck!.position.x + f.x * 2.4, ay = truck!.position.y + 0.9, az = truck!.position.z + f.z * 2.4;
    const bx = this.lx + Math.sin(this.lyaw) * 4.8, by = this.base + 1.1, bz = this.lz + Math.cos(this.lyaw) * 4.8;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const dist = Math.hypot(bx - ax, bz - az);
    const sag = dist <= ROPE ? Math.min(1.1, 0.35 + (ROPE - dist) * 0.08) : 0.08;
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      pos.setXYZ(i, ax + (bx - ax) * t, ay + (by - ay) * t - sag * Math.sin(Math.PI * t), az + (bz - az) * t);
    }
    pos.needsUpdate = true;
  }

  dispose() {
    this.disposed = true; this.active = false; this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.startRing?.remove(); this.goalRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) { try { m.geometry.dispose(); } catch { /* shared prop geometry */ } }
    });
    if (this.ropeLine?.material) (this.ropeLine.material as THREE.Material).dispose();
    this.loadGeo = null; this.ropeGeo = null;
    delete (this.game as any).skywayTowTug;
  }
}
