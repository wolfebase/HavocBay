import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import RAPIER from '@dimforge/rapier3d-compat';

// Mast foot on the south free strip of the (-451, 205) dock yard (containers
// fill z 182..222 there); the truck bed and donors sit in the south strip
// and the jib swings over open ground, never the stacks.
const CX = -451, CZ = 226, TRUCK_Z = 246, MAST_H = 22, JIB_R = 46, NEAR = 400;
const OPEN = 10, CLOSE = 18, DURATION = 240;
const DONOR_SPOTS = [
  { x: CX - 13, z: CZ + 6, yaw: 0.4 },
  { x: CX + 13, z: CZ + 4, yaw: -0.3 },
  { x: CX, z: CZ + 14, yaw: 1.2 },
];
const KINDS = ['sedan', 'hatchback-sports', 'muscle', 'suv', 'sedan-sports'].filter((k) => k in VEHICLE_SPECS);

function paint(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

export class MagnetCraneSnatch implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private slew = new THREE.Group();
  private trolley = new THREE.Group();
  private cable: THREE.Mesh;
  private magnetMesh: THREE.Mesh | null = null;
  private poleMesh: THREE.Mesh | null = null;
  private magnetMat = mats.unique({ color: 0xa67c18, roughness: 0.45, metalness: 0.65, emissive: 0xffaa00, emissiveIntensity: 0 }); // no glow while idle
  private padRing: InstHandle;
  private bedRing: InstHandle;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: 'idle' | 'lift' | 'swing' | 'drop' | 'recover' | 'done' = 'idle';
  private cars: Vehicle[] = [];
  private truck: Vehicle | null = null;
  private idx = 0;
  private left = 0;
  private swingT = 0;
  private swingFrom = { x: CX, z: CZ };
  private gustRolled = false;
  private gustHit = false;
  private doublePay = false;
  private recoverT = 0;
  private elapsed = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).magnetCraneSnatch = this;
    this.group.name = 'magnet-crane-snatch';
    this.game.gfx.scene.add(this.group);
    this.buildCrane();
    this.slew.visible = false; // rest front: weathered mast only; jib/magnet run only
    this.slew.position.set(CX, MAST_H, CZ);
    this.group.add(this.slew);
    this.trolley.position.set(0, -0.8, 12);
    this.slew.add(this.trolley);
    const cableGeo = new THREE.CylinderGeometry(0.06, 0.06, 14, 6);
    this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x2a2a2e, roughness: 0.7, metalness: 0.5 }));
    this.cable.position.y = -7.5;
    this.trolley.add(this.cable);
    const magGeo = new THREE.CylinderGeometry(1.15, 1.35, 0.55, 14);
    this.myGeos.push(magGeo);
    this.magnetMesh = new THREE.Mesh(magGeo, this.magnetMat);
    this.magnetMesh.castShadow = false;
    this.trolley.add(this.magnetMesh);
    const poleGeo = new THREE.CylinderGeometry(0.12, 0.12, 1.1, 6);
    this.myGeos.push(poleGeo);
    this.poleMesh = new THREE.Mesh(poleGeo, mats.std({ color: 0x888888, metalness: 0.8, roughness: 0.35 }));
    this.trolley.add(this.poleMesh);
    this.padRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.bedRing = inst.add('ring', { x: CX, y: 0.06, z: TRUCK_Z, scale: 4, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    g.translate(x, y, z); paint(g, color); parts.push(g);
  }

  private buildCrane() {
    const p: THREE.BufferGeometry[] = [];
    this.box(p, CX, 0.4, CZ, 9, 0.8, 9, 0x4a4f57);
    this.box(p, CX - 3.6, 0.4, CZ, 1, 0.8, 1, 0x6a7078);
    this.box(p, CX + 3.6, 0.4, CZ, 1, 0.8, 1, 0x6a7078);
    this.box(p, CX, 0.4, CZ - 3.6, 1, 0.8, 1, 0x6a7078);
    this.box(p, CX, 0.4, CZ + 3.6, 1, 0.8, 1, 0x6a7078);
    for (const [ox, oz] of [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]] as const) {
      this.box(p, CX + ox, MAST_H / 2 + 0.8, CZ + oz, 0.55, MAST_H, 0.55, 0xa67c18);
    }
    for (let i = 0; i < 5; i++) {
      const y = 3 + i * 4.4;
      this.box(p, CX, y, CZ, 3.1, 0.45, 0.45, 0x8a8f96);
      this.box(p, CX, y, CZ, 0.45, 0.45, 3.1, 0x8a8f96);
    }
    this.box(p, CX, MAST_H + 1.4, CZ, 3.4, 2.6, 3.4, 0xa67c18);
    this.box(p, CX, MAST_H + 3.4, CZ, 1.2, 0.6, 1.2, 0x222222);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.45 })); mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh); }
    const jp: THREE.BufferGeometry[] = [];
    this.box(jp, 0, 0, JIB_R / 2, 1.1, 1.1, JIB_R, 0xa67c18);
    this.box(jp, 0, 1.1, JIB_R / 2, 0.5, 0.5, JIB_R, 0x8a8f96);
    this.box(jp, 0, -1.1, JIB_R / 2, 0.5, 0.5, JIB_R, 0x8a8f96);
    this.box(jp, -2.6, 0, -2, 4.4, 2.4, 3, 0x3a3f47);
    this.box(jp, 0, 0, JIB_R - 1.5, 1.6, 1.4, 2, 0x8a6a14);
    this.box(jp, 0, 1.9, JIB_R - 1.5, 0.9, 0.7, 0.9, 0x222222);
    const jgeo = mergeGeometries(jp, false);
    jp.forEach((g) => g.dispose());
    if (jgeo) { this.myGeos.push(jgeo); const jib = new THREE.Mesh(jgeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.45 })); jib.castShadow = false; this.slew.add(jib); }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  private start() {
    if (this.state !== 'idle' || !this.open()) return;
    this.clearCars();
    this.idx = 0; this.left = DURATION; this.state = 'lift'; this.doublePay = false;
    const truckKind = 'truck' in VEHICLE_SPECS ? 'truck' : 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
    this.truck = this.game.spawnVehicle(truckKind, new THREE.Vector3(CX, 0.9, TRUCK_Z), Math.PI, 0x2a6fd8);
    this.truck.input.handbrake = true;
    const colors = [0xd8121f, 0x2a8fd8, 0xd8a020];
    for (let i = 0; i < 3; i++) {
      const v = this.game.spawnVehicle(KINDS[i % KINDS.length], new THREE.Vector3(DONOR_SPOTS[i].x, 0.9, DONOR_SPOTS[i].z), DONOR_SPOTS[i].yaw, colors[i]);
      v.input.handbrake = true;
      this.cars.push(v);
    }
    const yard = this.game.feature('ScrapYard');
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-crane-snatch', text: 'Snatch 3 donor cars onto the truck' });
    this.game.hud.toast('MAGNET CRANE SNATCH', yard ? 'Scrap-yard crane booked - 3 donors, 4 minutes' : '3 donors, 4 minutes - hold at each car');
    this.game.wanted.addHeat(40);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private donorPos(i: number) { return this.cars[i]?.position ?? new THREE.Vector3(DONOR_SPOTS[i].x, 0.9, DONOR_SPOTS[i].z); }
  private targetXZ(): { x: number; z: number } {
    if (this.state === 'lift' || this.state === 'recover') return { x: this.donorPos(this.idx).x, z: this.donorPos(this.idx).z };
    return { x: CX, z: TRUCK_Z };
  }

  private aimAt(x: number, z: number, dt: number) {
    const want = Math.atan2(x - CX, z - CZ);
    let d = want - this.slew.rotation.y;
    while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
    this.slew.rotation.y += d * Math.min(1, dt * 2.2);
    const wantR = Math.min(JIB_R - 2, Math.max(6, Math.hypot(x - CX, z - CZ)));
    this.trolley.position.z += (wantR - this.trolley.position.z) * Math.min(1, dt * 2.2);
    const cableLen = 14;
    const magY = this.state === 'swing' ? 9.4 : 13.5;
    this.cable.scale.y = Math.max(0.2, (MAST_H - 0.8 - magY) / cableLen);
    this.cable.position.y = -this.cable.scale.y * cableLen / 2;
    const hang = -this.cable.scale.y * cableLen;
    if (this.magnetMesh) this.magnetMesh.position.y = hang - 0.55;
    if (this.poleMesh) this.poleMesh.position.y = hang - 0.3;
  }

  private magnetWorld(out: THREE.Vector3) {
    const r = this.trolley.position.z;
    const a = this.slew.rotation.y;
    return out.set(CX + Math.sin(a) * r, MAST_H - 0.8 - this.cable.scale.y * 14 - 0.3, CZ + Math.cos(a) * r);
  }

  private lift() {
    const v = this.cars[this.idx];
    if (!v || v.destroyed || this.game.player.vehicle === v) return;
    this.gustRolled = false; this.gustHit = false;
    try {
      v.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    this.swingT = 0;
    const p = this.donorPos(this.idx);
    this.swingFrom.x = p.x; this.swingFrom.z = p.z;
    this.state = 'swing';
    this.magnetMat.emissiveIntensity = 2.2;
    this.game.hud.toast('MAGNET ON', 'Swinging to the truck bed');
  }

  private gustCheck() {
    if (this.gustRolled) return;
    this.gustRolled = true;
    const seed = Math.floor(this.game.gfx.timeOfDay * 60) * 31 + this.idx * 7 + 13;
    this.gustHit = (seed * 2654435761 % 100) / 100 < 0.3;
    if (this.gustHit) {
      this.game.hud.toast('WIND GUST!', 'Load dropped - 10 second reset');
      this.game.bus.emit('toast', { big: 'WIND GUST', small: 'Load dropped - recover it in 10s' });
    }
  }

  private swingUpdate(dt: number) {
    this.swingT += dt;
    const v = this.cars[this.idx];
    const dur = 4.2;
    const k = Math.min(1, this.swingT / dur);
    const ease = k * k * (3 - 2 * k);
    const tx = CX, tz = TRUCK_Z;
    const x = this.swingFrom.x + (tx - this.swingFrom.x) * ease;
    const z = this.swingFrom.z + (tz - this.swingFrom.z) * ease;
    void tx; void tz;
    const sway = Math.sin(this.swingT * 2.4) * 0.5 * Math.sin(k * Math.PI);
    if (v && !v.destroyed) {
      try {
        v.body.setTranslation({ x, y: 7.4 + Math.sin(k * Math.PI) * 1.2, z }, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      } catch { /* body gone */ }
    }
    this.aimAt(x, z, dt);
    this.cable.rotation.z = sway * 0.05;
    if (this.swingT > 1.2 && !this.gustRolled) this.gustCheck();
    if (this.gustHit && this.swingT > 1.4) {
      const p = v?.position.clone() ?? new THREE.Vector3(x, 7.4, z);
      this.dropLoad(p, false);
      this.doublePay = true;
      this.state = 'recover';
      this.recoverT = 10;
      return;
    }
    if (k >= 1) {
      this.state = 'drop';
      this.magnetMat.emissiveIntensity = 0;
      this.game.hud.toast('OVER THE BED', 'Hold at the truck to drop it');
    }
  }

  private dropLoad(at: THREE.Vector3, onTruck: boolean) {
    const v = this.cars[this.idx];
    if (!v || v.destroyed) return;
    try {
      v.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      v.body.setTranslation({ x: at.x, y: onTruck ? 1.7 : Math.max(0.9, at.y - 5.4), z: at.z }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    v.input.handbrake = true;
  }

  private drop() {
    const v = this.cars[this.idx];
    if (!v || v.destroyed || this.state !== 'drop') return;
    const slot = this.idx - 1 + 1;
    const offset = (this.idx - 1) * 4.2 - 4.2;
    void slot;
    this.dropLoad(new THREE.Vector3(CX + offset, 1.7, TRUCK_Z), true);
    const pay = this.doublePay ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'magnet crane drop' });
    this.game.hud.toast(this.doublePay ? 'DOUBLE PAY' : 'DROPPED', `+${pay} dollars`);
    this.doublePay = false;
    this.idx++;
    if (this.idx >= 3) {
      this.state = 'done';
      this.left = 0;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'magnet crane snatch complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-crane-snatch' });
      this.game.hud.toast('SNATCH COMPLETE', `+${PAY.big} dollars - all 3 cars on the truck`);
      this.clearCars();
      this.state = 'idle';
      this.slew.visible = false;
    } else {
      this.state = 'lift';
    }
  }

  private clearCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) this.game.removeVehicle(this.truck);
    this.truck = null;
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-crane-snatch' });
    this.game.hud.toast('TIME UP', 'Crane parks up - donors tow away');
    this.clearCars();
    this.state = 'idle';
    this.slew.visible = false;
  }

  busy(): boolean { return this.state !== 'idle'; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const hour = this.game.gfx.timeOfDay;
    const p = this.game.player.position;
    this.padRing.setVisible(this.state !== 'idle'); // rings run only
    this.bedRing.setVisible(this.state !== 'idle');
    this.slew.visible = this.state !== 'idle'; // jib + magnet run only
    const offer = (this.game as any).interact?.offer as ((o: unknown) => void) | undefined;
    if (this.state === 'idle') {
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        offer?.({ id: 'magnet-crane-start', x: CX, y: 1, z: CZ, r: 5, priority: 4, label: `Magnet crane snatch - 3 cars, +${PAY.big} dollars`, act: () => this.start() });
      }
      this.setHud(this.open() ? 'Magnet crane: hold at the crane to start a snatch' : `Magnet crane closed - opens ${OPEN}:00 (now ${Math.floor(hour)}:${String(Math.floor((hour % 1) * 60)).padStart(2, '0')})`);
      this.aimAt(CX, CZ + 12, dt); // idle: magnet hangs over the south strip
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.fail(); return; }
    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    const t = this.targetXZ();
    this.blip.x = t.x; this.blip.z = t.z;
    this.game.frameBlips.push(this.blip);
    if (this.state === 'lift') {
      this.aimAt(t.x, t.z, dt);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 36) {
        offer?.({ id: `magnet-crane-lift-${this.idx}`, x: t.x, y: 1, z: t.z, r: 5, priority: 5, hold: 1.5, label: `Lift donor ${this.idx + 1}/3 by the roof - hold to work`, act: () => this.lift() });
      }
      this.setHud(`Snatch ${this.idx}/3 delivered - lift donor ${this.idx + 1} - ${mins}:${String(secs).padStart(2, '0')} left`);
    } else if (this.state === 'swing') {
      this.swingUpdate(dt);
      this.setHud(`Swinging donor ${this.idx + 1}/3 - hold on... ${mins}:${String(secs).padStart(2, '0')} left`);
    } else if (this.state === 'drop') {
      this.aimAt(CX, TRUCK_Z, dt);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - TRUCK_Z) ** 2 < 36) {
        offer?.({ id: 'magnet-crane-drop', x: CX, y: 1, z: TRUCK_Z, r: 5, priority: 5, hold: 1, label: `Drop on truck bed - hold to work${this.doublePay ? ' (double pay!)' : ''} - +${this.doublePay ? PAY.petty * 2 : PAY.petty} dollars`, act: () => this.drop() });
      }
      this.setHud(`Donor ${this.idx + 1} over the bed - drop it - ${mins}:${String(secs).padStart(2, '0')} left`);
    } else if (this.state === 'recover') {
      this.recoverT -= dt;
      this.aimAt(this.donorPos(this.idx).x, this.donorPos(this.idx).z, dt);
      this.setHud(`Gust dropped the load! Re-lift in ${Math.max(0, Math.ceil(this.recoverT))}s - next drop pays double`);
      if (this.recoverT <= 0) this.state = 'lift';
    }
  }

  debug() {
    return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, delivered: this.idx, cars: this.cars.length, open: this.open(), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.magnetMat.dispose();
    this.padRing.remove();
    this.bedRing.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).magnetCraneSnatch;
  }
}
