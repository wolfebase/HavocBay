/**
 * S3641 - The Cloud Farm on Isla Fortuna (-520, 1850, ground y ~5.0). The
 * tank is the wind: a condenser tank only treats while it fogs, so you treat
 * on the fog, not on the timer. One strong shape - a timber control hut with
 * a thatch roof, a tank-rack front and a CLOUD FARM sign facing the show spot
 * (north), a parked real car at the hut apron - plus six condenser tanks,
 * a windmill and a bottled-cloud rack. The 60 s Fog Treat shift counts only
 * tanks treated while fogging; a clear tank costs 10 s. Six fog treats pay
 * PAY.job. Bottled cloud and the windmill spin keep their old pay. Treats
 * are interact offers, so phones tap them. Hut, tanks and windmill tower are
 * one merged vertex-colour mesh; fog and lamps are one merged pulse mesh each.
 * Six workers via PeopleKit, blades one mesh. Skipped beyond 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';

const OX = -520, OZ = 1850, NEAR = 300;
const OPEN = 7, CLOSE = 19, SHIFT_TIME = 60, NEED = 6, FOG_CYCLE = 9, FOG_LEN = 4, CLEAR_COST = 10;
const CYAN = 0x38d8ff, SKY = 0x9fd8ff, TEAL = 0x2a8a9a, STEEL = 0x8a939b;
const TIMBER = 0x8a6238, DARKWOOD = 0x5a4024, THATCH = 0xc9a35a, CREAM = 0xe8e0c8;
const DARK = 0x1d2b45, PALE = 0xd8dde2;

interface TankSpot { x: number; z: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 12, rx = 0, rz = 0) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.translate(x, y, z); return tint(flat(g), hex);
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(0.34, 0.75, 0.34, -0.12, 0.38, 0, 0x2e3238), box(0.34, 0.75, 0.34, 0.12, 0.38, 0, 0x2e3238),
    box(0.62, 0.7, 0.36, 0, 1.1, 0, 0xffffff), box(0.18, 0.6, 0.18, -0.42, 1.1, 0, 0xdddddd),
    box(0.18, 0.6, 0.18, 0.42, 1.1, 0, 0xdddddd),
    sph(0.19, 0, 1.62, 0, 0xd8b08a), sph(0.22, 0, 1.68, 0, 0x2a8a9a),
  ];
  return mergeGeometries(parts, false)!;
}

export class CloudFarm implements System {
  static anchor = { x: OX, z: OZ, r: 60 };
  private disposed = false;
  private root = new THREE.Group();
  private doorX = 0; private doorZ = 0;
  private kitMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 });
  private pulseMat = mats.unique({ color: 0xbfefff, emissive: CYAN, emissiveIntensity: 1, transparent: true, opacity: 0.85, roughness: 0.4 });
  private gateRing!: InstHandle;
  private blades!: THREE.Mesh;
  private kitMesh!: THREE.Mesh;
  private workers!: THREE.InstancedMesh;
  private fogMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private fogShown = false; private lastPulse = -1;
  private marker!: THREE.Mesh;
  private folk: Crowd | null = null;
  private car: Vehicle | null = null;
  private cols: RAPIER.Collider[] = [];
  private gy = 5;
  private tanks: TankSpot[] = [];
  private rack = { x: 0, z: 0 };
  private mill = { x: 0, z: 0 };
  private hut = { x: 0, z: 0 };
  private wx = new Float32Array(6); private wz = new Float32Array(6); private wphase = new Float32Array(6);
  private pwx = new Float32Array(6).fill(1e9); private pwz = new Float32Array(6).fill(1e9); private pyaw = new Float32Array(6).fill(1e9);
  private dummy = new THREE.Object3D(); private tmp = new THREE.Color();
  private mode: 'idle' | 'shift' | 'spin' = 'idle';
  private shiftLeft = 0; private treated = 0; private done: boolean[] = [];
  private order: number[] = [];
  private spinHits = 0; private sweep = 0; private sweepDir = 1;
  private bottleCd = 0; private spinCd = 0; private blipLeft = 0;
  private shifts = 0; private bottles = 0; private visible = false;
  private hud: HTMLDivElement; private bar: HTMLDivElement; private barFill: HTMLDivElement; private barMark: HTMLDivElement;
  private lastHud = ''; private lastBar = '';
  private blip = { x: 451, z: 41, color: '#38d8ff', size: 2 };

  constructor(private game: Game) {
    (game as any).cloudFarm = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bff0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.bar = document.createElement('div');
    this.bar.style.cssText = 'position:relative;height:14px;margin:4px auto 0;width:320px;background:#14242e;border:1px solid #38d8ff;border-radius:7px;overflow:hidden;display:none;pointer-events:none';
    this.barFill = document.createElement('div');
    this.barFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1d8fb0,#bff6ff)';
    this.barMark = document.createElement('div');
    this.barMark.style.cssText = 'position:absolute;top:0;bottom:0;width:4px;background:#fff;box-shadow:0 0 8px #fff;left:50%';
    this.bar.append(this.barFill, this.barMark);
    game.hud.region('bc').appendChild(this.bar);
    try { const y = this.game.city.heightAt(OX, OZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 5.0 */ }
    this.root.name = 'cloud-farm';
    this.game.gfx.scene.add(this.root);
    this.build();
  }

  debug() {
    let fogging = 0;
    for (let i = 0; i < this.tanks.length; i++) if (this.isFogging(i, this.game.time)) fogging++;
    return { active: this.mode !== 'idle', visible: this.visible, tanks: this.tanks.length, fogging,
      treated: this.mode === 'shift' ? this.treated : 0, mode: this.mode, shifts: this.shifts,
      bottles: this.bottles, spinHits: this.spinHits, ox: OX, oz: OZ, gy: +this.gy.toFixed(2) };
  }

  busy() { return this.mode !== 'idle'; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private isFogging(i: number, t: number) { return ((t + i * 1.5) % FOG_CYCLE) < FOG_LEN; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9))); } catch { /* no collider */ }
  }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private setBar(sweep: number) {
    const k = sweep.toFixed(1);
    if (k === this.lastBar) return;
    this.lastBar = k;
    this.bar.style.display = '';
    this.barMark.style.left = `${sweep * 100}%`;
  }
  private hideBar() { if (this.lastBar) { this.lastBar = ''; this.bar.style.display = 'none'; } }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private play(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, this.gy + 1, z) }); } catch { /* no audio */ }
  }

  private build() {
    const gy = this.gy;
    const kit: THREE.BufferGeometry[] = [];
    const fogParts: THREE.BufferGeometry[] = [];
    kit.push(box(36, 0.14, 26, OX, gy + 0.07, OZ, 0x9a8a6a)); // packed-earth apron
    kit.push(box(32, 0.06, 1.4, OX, gy + 0.18, OZ - 12.4, 0xd8c8a0)); // gravel apron edge, north
    // six condenser tanks: 2 rows x 3, glass dome + coil on each
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
      const x = OX - 14 + c * 8, z = OZ - 5 + r * 11;
      this.tanks.push({ x, z });
      kit.push(cyl(1.15, 1.3, 2.6, x, gy + 1.3, z, PALE, 14));
      kit.push(cyl(1.35, 1.35, 0.22, x, gy + 0.11, z, STEEL, 14));
      kit.push(cyl(1.2, 1.2, 0.12, x, gy + 2.66, z, CYAN, 14));
      const dome = new THREE.SphereGeometry(1.05, 12, 7, 0, Math.PI * 2, 0, Math.PI / 2);
      dome.translate(x, gy + 2.7, z); kit.push(tint(flat(dome), SKY));
      kit.push(box(0.7, 0.5, 0.06, x, gy + 1.4, z + 1.32, DARK));
      kit.push(box(0.4, 0.3, 0.07, x, gy + 1.4, z + 1.34, CYAN));
      kit.push(cyl(0.16, 0.16, 1.1, x - 1.35, gy + 0.55, z, TEAL, 8));
      const fog = new THREE.SphereGeometry(1.7, 12, 8); fog.scale(1, 0.32, 1); fog.translate(x, gy + 3.35, z);
      fogParts.push(flat(fog));
      this.solid(x, gy, z, 1.35, 1.35, 1.35);
    }
    // condenser pipes down each row
    for (const z of [OZ - 5, OZ + 6]) kit.push(cyl(0.14, 0.14, 24, OX - 14, gy + 0.55, z, TEAL, 8, 0, Math.PI / 2));
    // timber control hut, thatch roof, door + windows on the north face
    const hx = OX + 11, hz = OZ - 2;
    this.hut = { x: hx, z: hz };
    kit.push(box(10, 3.1, 8, hx, gy + 1.55, hz, CREAM));
    for (const px of [-5, 5]) for (const pz of [-4, 4]) kit.push(box(0.5, 3.1, 0.5, hx + px, gy + 1.55, hz + pz, TIMBER));
    for (const pz of [-4.05, 4.05]) kit.push(box(10.2, 0.28, 0.12, hx, gy + 2.85, hz + pz, TIMBER));
    kit.push(box(11.4, 0.18, 5.2, hx, gy + 3.72, hz - 2.1, THATCH, 0.36));
    kit.push(box(11.4, 0.18, 5.2, hx, gy + 3.72, hz + 2.1, THATCH, -0.36));
    kit.push(box(11.6, 0.2, 0.3, hx, gy + 4.5, hz, DARKWOOD));
    kit.push(box(1.5, 2.1, 0.12, hx, gy + 1.05, hz - 4.05, DARKWOOD)); // door, north
    kit.push(box(1.7, 0.12, 0.16, hx, gy + 2.2, hz - 4.06, TIMBER));
    for (const wx of [-3.4, 3.4]) {
      kit.push(box(1.7, 1.1, 0.1, hx + wx, gy + 1.7, hz - 4.05, DARK));
      kit.push(box(1.5, 0.9, 0.12, hx + wx, gy + 1.7, hz - 4.06, SKY));
    }
    this.solid(hx, gy, hz, 5, 1.6, 4);
    // tank-rack front: three mini condensers on a timber frame, north of the hut
    const rz = hz - 6.2;
    for (const px of [-4.6, 4.6]) kit.push(box(0.18, 2.2, 0.18, hx + px, gy + 1.1, rz, TIMBER));
    kit.push(box(9.6, 0.16, 0.3, hx, gy + 2.25, rz, TIMBER));
    kit.push(box(9.6, 0.12, 0.24, hx, gy + 0.9, rz, TIMBER));
    for (const dx of [-3, 0, 3]) {
      kit.push(cyl(0.55, 0.62, 1.7, hx + dx, gy + 1.75, rz, PALE, 12));
      const cap = new THREE.SphereGeometry(0.5, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2);
      cap.translate(hx + dx, gy + 2.6, rz); kit.push(tint(flat(cap), SKY));
    }
    // bottled-cloud rack
    const rx = OX - 18, rrz = OZ + 10;
    this.rack = { x: rx, z: rrz };
    for (const dx of [-2.2, 2.2]) kit.push(box(0.14, 1.9, 0.14, rx + dx, gy + 0.95, rrz, TIMBER));
    for (let s = 0; s < 3; s++) kit.push(box(4.8, 0.1, 1.2, rx, gy + 0.45 + s * 0.65, rrz, 0x9a7a4a));
    for (let s = 0; s < 3; s++) for (let b = 0; b < 5; b++) {
      kit.push(cyl(0.16, 0.2, 0.42, rx - 1.8 + b * 0.9, gy + 0.72 + s * 0.65, rrz, SKY, 8));
      kit.push(sph(0.15, rx - 1.8 + b * 0.9, gy + 0.98 + s * 0.65, rrz, 0xffffff));
    }
    this.solid(rx, gy, rrz, 2.4, 0.9, 0.6);
    // windmill tower
    const mx = OX - 4, mz = OZ - 10;
    this.mill = { x: mx, z: mz };
    kit.push(cyl(1.15, 1.5, 9.5, mx, gy + 4.75, mz, 0xd8cfb8, 12));
    kit.push(cyl(1.3, 1.3, 0.3, mx, gy + 9.6, mz, STEEL, 12));
    kit.push(box(2.4, 1.8, 2.4, mx, gy + 0.9, mz + 1.2, TIMBER));
    kit.push(box(2.8, 0.16, 2.8, mx, gy + 1.85, mz + 1.2, THATCH));
    kit.push(box(0.8, 1.3, 0.1, mx, gy + 0.65, mz + 2.45, DARKWOOD));
    this.solid(mx, gy, mz, 1.5, 4.7, 1.5);
    const geo = mergeGeometries(kit, false); kit.forEach((g) => g.dispose());
    if (geo) { this.kitMesh = new THREE.Mesh(geo, this.kitMat); this.kitMesh.castShadow = true; this.kitMesh.receiveShadow = true; this.kitMesh.name = 'cloudfarm-kit'; this.kitMesh.frustumCulled = false; this.kitMesh.matrixAutoUpdate = false; this.kitMesh.updateMatrix(); this.root.add(this.kitMesh); }
    const fogGeo = mergeGeometries(fogParts, false); fogParts.forEach((g) => g.dispose());
    if (fogGeo) { this.fogMesh = new THREE.Mesh(fogGeo, this.pulseMat); this.fogMesh.name = 'cloudfarm-fog'; this.fogMesh.frustumCulled = false; this.fogMesh.matrixAutoUpdate = false; this.fogMesh.updateMatrix(); this.fogMesh.visible = false; this.root.add(this.fogMesh); }
    // rack lamps on the pulse material: hut roof, rack post, windmill cap
    const lampParts: THREE.BufferGeometry[] = [];
    for (const [lx, ly, lz] of [[hx - 4.6, gy + 4.7, hz - 3.4], [rx + 2.2, gy + 2.15, rrz], [mx, gy + 10.05, mz]] as const) {
      const lamp = new THREE.SphereGeometry(0.18, 8, 6); lamp.translate(lx, ly, lz); lampParts.push(flat(lamp));
    }
    const lampGeo = mergeGeometries(lampParts, false); lampParts.forEach((g) => g.dispose());
    if (lampGeo) { this.lampMesh = new THREE.Mesh(lampGeo, this.pulseMat); this.lampMesh.name = 'cloudfarm-lamps'; this.lampMesh.frustumCulled = false; this.lampMesh.matrixAutoUpdate = false; this.lampMesh.updateMatrix(); this.root.add(this.lampMesh); }
    // windmill blades: hub + 4 lattice sails, spun about local Z
    const bp: THREE.BufferGeometry[] = [];
    for (let a = 0; a < 4; a++) {
      const sail = new THREE.BoxGeometry(0.9, 4.4, 0.08); sail.translate(0, 2.4, 0); sail.rotateZ(a * Math.PI / 2); bp.push(tint(flat(sail), CREAM));
      const bar = new THREE.BoxGeometry(0.12, 4.6, 0.12); bar.translate(0, 2.4, -0.12); bar.rotateZ(a * Math.PI / 2); bp.push(tint(flat(bar), TIMBER));
    }
    const hub = new THREE.SphereGeometry(0.42, 10, 8); bp.push(tint(flat(hub), CYAN));
    const bgeo = mergeGeometries(bp, false);
    if (bgeo) {
      this.blades = new THREE.Mesh(bgeo, this.kitMat);
      this.blades.position.set(mx, gy + 9.6, mz - 1.55); this.blades.name = 'cloudfarm-blades'; this.blades.frustumCulled = false;
      this.root.add(this.blades);
    }
    // workers
    this.workers = new THREE.InstancedMesh(personGeometry(), this.kitMat, 6);
    this.workers.name = 'cloudfarm-workers'; this.workers.frustumCulled = false;
    this.workers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) {
      this.wx[i] = this.tanks[i].x; this.wz[i] = this.tanks[i].z + 2.2; this.wphase[i] = i * 1.31;
      this.tmp.setHSL((i * 0.6180339887) % 1, 0.55, 0.55); this.workers.setColorAt(i, this.tmp);
      this.dummy.position.set(this.wx[i], gy, this.wz[i]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.workers.setMatrixAt(i, this.dummy.matrix);
      this.pwx[i] = this.wx[i]; this.pwz[i] = this.wz[i]; this.pyaw[i] = 0;
    }
    if (this.workers.instanceColor) this.workers.instanceColor.needsUpdate = true;
    this.root.add(this.workers);
    this.folk = dressPeople(this.workers, 'worker', { trial: true, owner: this.workers });
    this.marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.65), this.pulseMat);
    this.marker.name = 'cloudfarm-marker'; this.marker.visible = false; this.root.add(this.marker);
    this.doorX = hx; this.doorZ = hz - 6.5;
    this.gateRing = inst.add('ring', { x: hx, y: gy + 0.05, z: hz - 6.5, scale: 2.5, color: CYAN, owner: this.root });
    // At rest: one CLOUD FARM sign beside the hut door, plus the ring above - tanks, workers and fog only on a live run.
    props.add(this.root, 'sign', { x: hx - 3.5, y: gy, z: hz - 6.2, rotY: Math.PI, text: 'CLOUD FARM', color: CYAN });
    // one parked real car at the hut apron
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(hx + 1, gy + 0.9, hz - 9.5), Math.PI / 2, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private startShift() {
    if (this.mode !== 'idle' || !this.isOpen()) return;
    this.mode = 'shift'; this.shiftLeft = SHIFT_TIME; this.treated = 0;
    this.done = this.tanks.map(() => false);
    this.order = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5);
    this.game.bus.emit('toast', { big: 'FOG TREAT SHIFT', small: `Treat a tank only while it fogs - ${NEED} in 60 s` });
  }
  private endShift(pay: boolean) {
    const done = this.treated;
    this.mode = 'idle'; if (this.marker.visible) this.marker.visible = false; this.hideBar();
    if (pay && done >= NEED) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cloud farm fog treats' });
      this.game.bus.emit('toast', { big: 'FARM BANKED', small: `6 fog treats - +${PAY.job} dollars` });
    } else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${done} of ${NEED} fog treats - no payout` });
  }
  private treat(i: number) {
    if (this.disposed || this.mode !== 'shift' || this.done[i]) return;
    const tk = this.tanks[i];
    if (this.isFogging(i, this.game.time)) {
      this.done[i] = true; this.treated++;
      this.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', tk.x, tk.z);
      this.game.bus.emit('toast', { big: 'FOG TREAT', small: `${this.treated} of ${NEED} - caught on the fog` });
      if (this.treated >= NEED) this.endShift(true);
    } else {
      this.shiftLeft -= CLEAR_COST;
      this.game.bus.emit('toast', { big: 'CLEAR TANK', small: `No fog - ${CLEAR_COST} s gone` });
      if (this.shiftLeft <= 0) this.endShift(false);
    }
  }
  private updateShift(dt: number, t: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(false); return; }
    let next = -1;
    for (const i of this.order) if (!this.done[i]) { next = i; break; }
    if (next >= 0) {
      const target = this.tanks[next];
      if (!this.marker.visible) this.marker.visible = true;
      this.marker.position.set(target.x, this.gy + 4.2 + Math.sin(t * 5) * 0.15, target.z);
      this.marker.rotation.y = t * 2; this.marker.rotation.x = t * 1.3;
    }
    this.setHud(`FOG TREATS ${this.treated}/${NEED} - ${Math.ceil(this.shiftLeft)}s - wait for the fog`);
  }
  private startSpin() {
    if (this.mode !== 'idle' || !this.isOpen() || this.spinCd > 0) return;
    this.mode = 'spin'; this.spinHits = 0; this.sweep = 0; this.sweepDir = 1;
    this.game.bus.emit('toast', { big: 'WINDMILL SPIN', small: 'Hit in the green zone, 3 times' });
  }
  private endSpin(ok: boolean) {
    this.mode = 'idle'; this.hideBar(); this.setHud('');
    if (ok) {
      this.spinCd = 60;
      this.game.bus.emit('cash', { amount: 25, reason: 'cloud farm windmill spin' });
      this.game.bus.emit('toast', { big: 'SPINNING!', small: '+25 dollars - the blades sang' });
    } else this.game.bus.emit('toast', { big: 'SPIN MISSED', small: 'The sweep left the green zone' });
  }
  private trySpinHit() {
    if (this.mode !== 'spin') return;
    if (this.sweep >= 0.45 && this.sweep <= 0.62) {
      this.spinHits++;
      this.game.shake = Math.max(this.game.shake, 0.01);
      this.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', this.mill.x, this.mill.z);
      if (this.spinHits >= 3) this.endSpin(true);
      else this.game.bus.emit('toast', { big: 'SPIN HIT', small: `${this.spinHits} of 3` });
    } else this.endSpin(false);
  }
  private updateSpin(dt: number) {
    this.sweep += this.sweepDir * dt * 1.1;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.setBar(this.sweep);
    this.setHud(`WINDMILL ${this.spinHits}/3 - ${this.sweep >= 0.45 && this.sweep <= 0.62 ? 'IN THE GREEN - HIT NOW' : 'WAIT FOR GREEN'}`);
    if (this.game.input.pressed('KeyE')) this.trySpinHit();
  }
  private bottle() {
    const g = this.game;
    if (this.bottleCd > 0 || this.mode !== 'idle') return;
    if (g.player.cash < 20) { g.bus.emit('toast', { big: 'NEED 20 DOLLARS', small: 'A bottled cloud costs what it weighs in gold' }); return; }
    g.bus.emit('cash', { amount: -20, reason: 'cloud farm bottled cloud' });
    g.player.health = Math.min(100, g.player.health + 10);
    this.bottles++; this.bottleCd = 30; this.blipLeft = 300;
    g.bus.emit('toast', { big: 'BOTTLED CLOUD', small: '+10 HP - a weather-job blip is on your minimap' });
  }
  private updateWorkers(dt: number, _t: number) {
    const hour = this.game.gfx.timeOfDay;
    let dirty = false;
    for (let i = 0; i < 6; i++) {
      let tx: number, tz: number;
      if (hour >= 10 && hour < 16) { tx = this.mill.x + 2.5; tz = this.mill.z + 2; }
      else if (hour >= 16) { tx = this.rack.x - 2 + (i % 3); tz = this.rack.z + 1.6; }
      else { tx = this.tanks[i].x; tz = this.tanks[i].z + 2.2; }
      const dx = tx - this.wx[i], dz = tz - this.wz[i], d = Math.hypot(dx, dz);
      if (d > 0.15) { const step = Math.min(d, 1.6 * dt); this.wx[i] += dx / d * step; this.wz[i] += dz / d * step; }
      const yaw = d > 0.15 ? Math.atan2(dx, dz) : this.pyaw[i] === 1e9 ? 0 : this.pyaw[i];
      if (Math.abs(this.wx[i] - this.pwx[i]) < 0.01 && Math.abs(this.wz[i] - this.pwz[i]) < 0.01 && Math.abs(yaw - this.pyaw[i]) < 0.005) continue;
      this.pwx[i] = this.wx[i]; this.pwz[i] = this.wz[i]; this.pyaw[i] = yaw;
      this.dummy.position.set(this.wx[i], this.gy, this.wz[i]);
      this.dummy.rotation.set(0, yaw, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.workers.setMatrixAt(i, this.dummy.matrix); dirty = true;
    }
    if (dirty) this.workers.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position, t = g.time, cam = g.gfx.camera.position;
    const cdx = cam.x - OX, cdz = cam.z - OZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) {
      const ride: any = g.player.vehicle ?? (g as any).flying;
      const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
      if (!rp || ((p.x - OX) ** 2 + (p.z - OZ) ** 2 > 3600 && (rp.x - OX) ** 2 + (rp.z - OZ) ** 2 > 3600)) {
        if (this.visible) { this.visible = false; this.root.visible = false; }
        if (this.mode === 'shift') this.endShift(false);
        else if (this.mode === 'spin') this.endSpin(false);
        this.setHud(''); this.hideBar();
      }
      return;
    }
    if (!this.visible) { this.visible = true; this.root.visible = true; }
    const d = Math.hypot(p.x - OX, p.z - OZ);
    const pulse = Math.round((0.8 + Math.sin(t * 4) * 0.45) * 20) / 20;
    if (pulse !== this.lastPulse) { this.lastPulse = pulse; this.pulseMat.emissiveIntensity = pulse; }
    let anyFog = false;
    for (let i = 0; i < this.tanks.length; i++) if (this.isFogging(i, t)) { anyFog = true; break; }
    if (this.fogMesh && anyFog !== this.fogShown) { this.fogShown = anyFog; this.fogMesh.visible = anyFog; }
    if (this.blades) this.blades.rotation.z -= dt * (this.isOpen() ? 2 : 0.6);
    this.bottleCd = Math.max(0, this.bottleCd - dt);
    this.spinCd = Math.max(0, this.spinCd - dt);
    if (this.blipLeft > 0) { this.blipLeft -= dt; g.frameBlips.push(this.blip); }
    if (d < 140) this.updateWorkers(dt, t);
    if (this.mode === 'shift') { this.updateShift(dt, t); this.offerShift(); return; }
    if (this.mode === 'spin') { this.updateSpin(dt); this.offerSpin(); return; }
    this.setHud(this.isOpen() ? '' : 'CLOUD FARM - opens 07:00');
    if (g.dead || g.player.vehicle || !this.isOpen()) return;
    const offer = (o: any) => { try { (g as any).interact?.offer(o); } catch { /* no interact */ } };
    for (let i = 0; i < this.tanks.length; i++) {
      const tk = this.tanks[i];
      if (Math.hypot(p.x - tk.x, p.z - tk.z) < 4) {
        offer({ id: `cloudfarm-shift-${i}`, x: tk.x, y: this.gy + 1, z: tk.z, r: 4, priority: 4,
          label: `Fog Treat shift - ${NEED} tanks, ${PAY.job} dollars`, act: () => this.startShift() });
        break;
      }
    }
    // The hut-door ring is a second visible start for the shift.
    if (Math.hypot(p.x - this.doorX, p.z - this.doorZ) < 4) {
      offer({ id: 'cloudfarm-shift-door', x: this.doorX, y: this.gy + 1, z: this.doorZ, r: 4, priority: 4,
        label: `Fog Treat shift - ${NEED} tanks, ${PAY.job} dollars`, act: () => this.startShift() });
    }
    if (Math.hypot(p.x - this.rack.x, p.z - this.rack.z) < 3.4) {
      offer({ id: 'cloudfarm-bottle', x: this.rack.x, y: this.gy + 1, z: this.rack.z, r: 3.4, priority: 3,
        label: this.bottleCd > 0 ? 'Bottled cloud - on cooldown' : 'Bottled cloud - 20 dollars, +10 HP', act: () => this.bottle() });
    }
    if (Math.hypot(p.x - this.mill.x, p.z - this.mill.z) < 3.8) {
      offer({ id: 'cloudfarm-spin', x: this.mill.x, y: this.gy + 1, z: this.mill.z, r: 3.8, priority: 3,
        label: this.spinCd <= 0 ? 'Windmill spin - 3 hits pay 25 dollars' : 'Windmill - on cooldown', act: () => this.startSpin() });
    }
  }

  private offerShift() {
    const g = this.game, p = g.player.position;
    if (g.dead || g.player.vehicle) return;
    for (let i = 0; i < this.tanks.length; i++) {
      if (this.done[i]) continue;
      const tk = this.tanks[i];
      if (Math.hypot(p.x - tk.x, p.z - tk.z) >= 4) continue;
      const fogging = this.isFogging(i, g.time);
      (g as any).interact?.offer({ id: `cloudfarm-treat-${i}`, x: tk.x, y: this.gy + 1, z: tk.z, r: 4, priority: 5,
        label: fogging ? `Fog treat ${this.treated + 1}/${NEED} - FOGGING NOW` : `Treat tank - CLEAR, costs ${CLEAR_COST}s`, act: () => this.treat(i) });
    }
  }
  private offerSpin() {
    const g = this.game, p = g.player.position;
    if (g.dead || g.player.vehicle) return;
    if (Math.hypot(p.x - this.mill.x, p.z - this.mill.z) >= 3.8) return;
    (g as any).interact?.offer({ id: 'cloudfarm-spin-hit', x: this.mill.x, y: this.gy + 1, z: this.mill.z, r: 3.8, priority: 5,
      label: this.sweep >= 0.45 && this.sweep <= 0.62 ? 'SPIN - HIT NOW' : 'Windmill spin - wait for green', act: () => this.trySpinHit() });
  }

  dispose() {
    this.disposed = true;
    if (this.mode !== 'idle') { this.mode = 'idle'; this.marker.visible = false; this.hideBar(); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.cols.length = 0;
    this.gateRing?.remove();
    this.folk?.dispose(); this.folk = null;
    this.game.gfx.scene.remove(this.root);
    if (this.kitMesh) this.kitMesh.geometry.dispose();
    if (this.fogMesh) this.fogMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    if (this.blades) this.blades.geometry.dispose();
    if (this.workers) this.workers.geometry.dispose();
    this.marker.geometry.dispose();
    this.pulseMat.dispose();
    this.hud.remove(); this.bar.remove();
    delete (this.game as any).cloudFarm;
  }
}
