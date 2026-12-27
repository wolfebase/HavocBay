import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -517, CZ = -360; // Rust Docks front, east strip x -529..-505, ground y 0
const NEAR = 300;
const DURATION = 150;
const GOAL = 6;
const CABLE_L = 11;
const TOWER_H = 14;
const TIP_X = 12.5; // jib tip east of the tower: the stack pad sits under it
const PAD_X = CX + TIP_X, PAD_Z = CZ;
const POST_X = CX - 4, POST_Z = CZ + 6; // control post, south-west of the tower
const DROP_ANGLE = 0.62;
const TRUCK_X = -503, TRUCK_Z = -351;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class CraneSwingLoad implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private slew = new THREE.Group();
  private pivot = new THREE.Group();
  private lampHead: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fe8d0', size: 10 };
  private truck: Vehicle | null = null;
  private state: 'idle' | 'active' = 'idle';
  private placed = 0;
  private timeLeft = 0;
  private phi = 0; private phiV = 0; // swing along the jib (+x)
  private psi = 0; private psiV = 0; // swing across the jib (+z)
  private gustT = 0;
  private leanAxis = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).craneSwingLoad = this;
    this.group.name = 'crane-swing-load';
    this.runGroup.name = 'crane-swing-load-run';
    this.runGroup.visible = false;
    this.lampMat = mats.unique({ color: 0x554411, emissive: 0xffb03a, emissiveIntensity: 1.4, roughness: 0.5 });
    this.build();
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, placed: this.placed, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0, swing: Math.round(Math.max(Math.abs(this.phi), Math.abs(this.psi)) * 100) / 100, hasTruck: !!this.truck };
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true;
    return m;
  }

  private build() {
    const mat = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.3 }); // rust / teal / dark-yellow weathered
    const p: THREE.BufferGeometry[] = [];
    // marked stack pad under the tip, tower, base, control post
    p.push(part(new THREE.BoxGeometry(7, 0.35, 7), PAD_X, 0.18, PAD_Z, 0x4a4e55));
    p.push(part(new THREE.BoxGeometry(7.3, 0.14, 0.5), PAD_X, 0.36, PAD_Z - 3.5, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(7.3, 0.14, 0.5), PAD_X, 0.36, PAD_Z + 3.5, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(0.5, 0.14, 7.3), PAD_X - 3.5, 0.36, PAD_Z, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(0.5, 0.14, 7.3), PAD_X + 3.5, 0.36, PAD_Z, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(5.4, 0.9, 5.4), CX, 0.45, CZ, 0x6a6f76));
    for (const [lx, lz] of [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]] as const) {
      p.push(part(new THREE.BoxGeometry(0.6, TOWER_H, 0.6), CX + lx, 0.9 + TOWER_H / 2, CZ + lz, 0xc98a12)); // dark-yellow
    }
    for (let i = 0; i < 4; i++) {
      const y = 3.4 + i * 3.3;
      p.push(part(new THREE.BoxGeometry(4.5, 0.35, 4.5), CX, y, CZ, 0x8f5a0e)); // rust tone
      p.push(part(new THREE.BoxGeometry(0.35, 0.35, 4.5), CX, y, CZ - 2.1, 0x2fe8d0, 0, 0, 0.5));
    }
    p.push(part(new THREE.BoxGeometry(5.2, 0.6, 5.2), CX, TOWER_H + 1.2, CZ, 0x39434e));
    p.push(part(new THREE.BoxGeometry(1.1, 1.2, 1.1), POST_X, 0.6, POST_Z, 0x2f7fd8));
    p.push(part(new THREE.BoxGeometry(1.4, 0.25, 1.4), POST_X, 1.32, POST_Z, 0xffd23f));
    // sodium yard lamp pole (head is the breathing unique emissive mesh below)
    p.push(part(new THREE.CylinderGeometry(0.09, 0.12, 4.4, 6), PAD_X - 4.2, 2.2, PAD_Z + 4.2, 0x39434e));
    const staticMesh = this.merge(p, mat);
    if (staticMesh) { staticMesh.matrixAutoUpdate = false; staticMesh.updateMatrix(); this.runGroup.add(staticMesh); }
    const headGeo = new THREE.SphereGeometry(0.34, 10, 8);
    this.geos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(PAD_X - 4.2, 4.55, PAD_Z + 4.2);
    this.runGroup.add(this.lampHead);
    try {
      props.add(this.runGroup, 'neon', { x: CX - 2, y: 4.2, z: CZ - 6, rotY: Math.PI / 2, text: 'CRANE', color: 0x2fe8d0 });
      props.add(this.runGroup, 'lamp', { x: CX - 8, z: CZ + 6 });
      props.add(this.runGroup, 'floodlight', { x: CX + 8, z: CZ - 7, rotY: Math.PI });
      props.add(this.runGroup, 'crates', { x: CX - 9, z: CZ - 5, rotY: 0.4, color: 0x8a5a30 });
      props.add(this.runGroup, 'sign', { x: CX - 11, z: CZ + 2, rotY: Math.PI / 2, text: 'RUST DOCKS\nSTACK PAD', color: 0xc25e12 });
      props.add(this.runGroup, 'cones', { x: CX + 15, z: CZ + 5, rotY: -Math.PI / 2 });
    } catch { /* dressing is optional */ }
    this.buildSlew(mat);
    this.buildLoad(mat);
    this.group.add(this.runGroup);
    // At rest only the SWING sign and one ring show; tower, load and truck appear on a run.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI, text: 'SWING', color: 0x2fe8d0 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x2fe8d0, owner: this.group });
  }

  private buildSlew(mat: THREE.Material) {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(4.6, 2.2, 3.4), 0, 1.1, 0, 0xc98a12));
    p.push(part(new THREE.BoxGeometry(4.2, 0.5, 3.0), 0, 2.5, 0, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(3.4, 1.1, 3.0), -5.6, 1.0, 0, 0x6a6f76));
    p.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), -3.8, 2.2, 0, 0xff4444));
    for (const dz of [-0.8, 0.8]) {
      p.push(part(new THREE.BoxGeometry(TIP_X + 1, 0.5, 0.5), TIP_X / 2, 4.2, dz, 0xc98a12));
      p.push(part(new THREE.BoxGeometry(TIP_X + 1, 0.5, 0.5), TIP_X / 2, 2.6, dz, 0x8f5a0e));
    }
    for (let i = 0; i < 5; i++) {
      const x = 1 + i * 2.6;
      p.push(part(new THREE.BoxGeometry(0.35, 1.9, 0.35), x, 3.4, -0.8, 0x8a8f96));
      p.push(part(new THREE.BoxGeometry(0.35, 1.9, 0.35), x, 3.4, 0.8, 0x8a8f96));
      if (i < 4) p.push(part(new THREE.BoxGeometry(0.3, 0.3, 1.7), x + 1.3, 3.4, 0, 0x6a6f76, 0, 0, 0.5));
    }
    p.push(part(new THREE.BoxGeometry(1.4, 1.6, 1.4), TIP_X, 4.2, 0, 0xffd23f));
    p.push(part(new THREE.BoxGeometry(1.6, 3.4, 0.35), 0, 4.6, 0, 0x39434e));
    const mesh = this.merge(p, mat);
    if (mesh) this.slew.add(mesh);
    this.slew.position.set(CX, TOWER_H + 1.5, CZ);
    this.runGroup.add(this.slew);
    this.pivot.position.set(TIP_X, 4.2, 0);
    this.slew.add(this.pivot);
  }

  private buildLoad(mat: THREE.Material) {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CylinderGeometry(0.09, 0.09, CABLE_L, 6), 0, -CABLE_L / 2, 0, 0x222222));
    p.push(part(new THREE.BoxGeometry(0.7, 0.4, 0.7), 0, -CABLE_L - 0.2, 0, 0x39434e));
    p.push(part(new THREE.BoxGeometry(3.2, 2.2, 2.4), 0, -CABLE_L - 1.5, 0, 0xc25e12)); // weathered container
    p.push(part(new THREE.BoxGeometry(3.4, 0.3, 2.6), 0, -CABLE_L - 0.5, 0, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(3.4, 0.3, 2.6), 0, -CABLE_L - 2.5, 0, 0x8f5a0e));
    p.push(part(new THREE.BoxGeometry(0.3, 2.2, 0.3), 1.7, -CABLE_L - 1.5, 1.1, 0xffd23f));
    const mesh = this.merge(p, mat);
    if (mesh) this.pivot.add(mesh);
  }

  private spawnTruck() {
    try {
      if (!this.game.spawnVehicle) return;
      if (this.truck && !this.truck.destroyed) return;
      const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(TRUCK_X, 0.9, TRUCK_Z), Math.PI / 2, 0xe8b23a);
      v.input.handbrake = true;
      this.truck = v;
    } catch { this.truck = null; }
  }

  private removeTruck() {
    if (this.truck && this.game.player?.vehicle !== this.truck && !this.truck.destroyed) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private windVec(out: { x: number; z: number }) {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') { out.x = w.x; out.z = w.z; return; }
    out.x = Math.sin(this.game.time * 0.23) * 6; out.z = Math.cos(this.game.time * 0.31) * 4;
  }

  private gust(strength: number) {
    const w = { x: 0, z: 0 }; this.windVec(w);
    const len = Math.hypot(w.x, w.z) || 1;
    // the wind lies: the gust shoves across the jib as often as along it
    this.phiV += (w.x / len) * strength + (Math.random() < 0.5 ? 0.35 : -0.35);
    this.psiV += (w.z / len) * strength * 0.8;
    this.game.hud.toast('GUST', 'The wind is lying - watch the load, not the sky');
  }

  private start() {
    if (this.state === 'active') return;
    if (this.game.player?.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Work the crane on foot'); return; }
    this.state = 'active';
    this.runGroup.visible = true;
    this.spawnTruck();
    this.placed = 0; this.timeLeft = DURATION; this.gustT = 6;
    this.phi = 0.25; this.phiV = 0.3; this.psi = 0; this.psiV = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-swing-load', text: 'Land 6 loads leaning with the swing' });
    this.game.hud.toast('LEAN LANDING', `6 loads in ${DURATION} seconds - lean with the swing`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private stop(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.removeTruck();
    this.phi = 0; this.phiV = 0; this.psi = 0; this.psiV = 0;
    this.pivot.rotation.set(0, 0, 0);
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crane-swing-load' });
      this.game.hud.toast('SWING BANKED', `${GOAL} clean landings - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-swing-load' });
      this.game.hud.toast('SHIFT OVER', why || 'Out of time');
    }
    this.setHud('');
  }

  private offsets() { return { x: Math.sin(this.phi) * CABLE_L, z: Math.sin(this.psi) * CABLE_L }; }

  // Lean into it: load close to the pad and travelling toward the centre,
  // or leaning with its motion (input matches its velocity) widens the window.
  private inWindow() {
    const o = this.offsets();
    const toward = o.x * this.phiV < 0.4 && o.z * this.psiV < 0.4;
    const withSwing = (this.leanAxis !== 0 && Math.sign(this.leanAxis) === Math.sign(this.phiV)) || this.leanAxis === 0;
    const reach = withSwing && toward ? 2.3 : 1.7;
    return Math.max(Math.abs(o.x), Math.abs(o.z)) < reach;
  }

  private tryLand() {
    if (this.state !== 'active') return;
    if (this.inWindow()) {
      this.placed++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crane lean landing' });
      this.game.hud.toast(`LOAD ${this.placed}/${GOAL} ON THE PAD`, `+${PAY.petty} dollars - lean with the next swing`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.placed >= GOAL) { this.stop(true); return; }
      this.phi = 0.15; this.phiV = 0.2; this.psi = 0.1; this.psiV = 0.1;
      this.gust(0.5 + Math.random() * 0.5); // the wind lies between loads
      return;
    }
    // fighting the swing: pumping against it costs 10 seconds
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.phiV += this.leanAxis !== 0 ? -this.leanAxis * 0.5 : 0.4;
    this.game.hud.toast('FIGHTING THE SWING', '-10 seconds - lean with it, not against it');
    if (this.timeLeft <= 0) this.stop(false, 'Out of time');
  }

  private dropLoad() {
    this.phi = 0.3; this.phiV = 0.2; this.psi = 0; this.psiV = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.wanted.addHeat(60);
    this.game.bus.emit('crime', { kind: 'crane-load-drop', heat: 60, position: this.game.player.position.clone() });
    this.game.hud.toast('LOAD DROPPED', 'Heat is up - ease off the lean');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.stop(false, 'Out of time');
  }

  private stepPhysics(d: number) {
    const w = { x: 0, z: 0 }; this.windVec(w);
    const active = this.state === 'active';
    // lean input pumps the pendulum (G2 balance); the wind pushes it too
    this.leanAxis = active && !this.game.player?.vehicle && !this.game.player?.frozen ? (this.game.input?.axis?.('KeyA', 'KeyD') ?? 0) : 0;
    if (active) this.phiV += this.leanAxis * 1.1 * d;
    this.phiV += (-(9.8 / CABLE_L) * Math.sin(this.phi) - 0.07 * this.phiV + (active ? w.x * 0.012 : Math.sin(this.game.time * 0.7) * 0.05)) * d;
    this.phi += this.phiV * d;
    this.psiV += (-(9.8 / CABLE_L) * Math.sin(this.psi) - 0.07 * this.psiV + (active ? w.z * 0.012 : Math.sin(this.game.time * 0.9 + 1) * 0.05)) * d;
    this.psi += this.psiV * d;
    if (active) {
      this.gustT -= d;
      if (this.gustT <= 0) { this.gustT = 7 + Math.random() * 4; this.gust(0.4 + Math.random() * 0.4); }
      if (Math.max(Math.abs(this.phi), Math.abs(this.psi)) > DROP_ANGLE) this.dropLoad();
    }
    this.pivot.rotation.z = -this.phi;
    this.pivot.rotation.x = this.psi;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx?.camera?.position;
    if (!cam || Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.state === 'active') {
      // sodium pad lamp breathes on its one unique emissive material
      this.lampMat.emissiveIntensity = 1.3 + Math.sin(this.game.time * 2.2) * 0.55;
      this.stepPhysics(d);
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.stop(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false, 'Out of time'); return; }
      const secs = Math.ceil(this.timeLeft);
      const o = this.offsets();
      const lean = this.inWindow();
      this.setHud(`LEAN ${this.placed}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${lean ? 'IN THE PAD - lower now' : Math.abs(o.x) > Math.abs(o.z) ? (o.x > 0 ? 'swing is east - lean west' : 'swing is west - lean east') : (o.z > 0 ? 'swing is south - lean north' : 'swing is north - lean south')}`);
      this.blip.x = PAD_X; this.blip.z = PAD_Z;
      this.game.frameBlips.push(this.blip);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - POST_X, p.z - POST_Z) < 7) {
        inter.offer({ id: 'crane-swing-land', x: POST_X, y: 1.3, z: POST_Z, r: 6, priority: 9, hold: 1, label: lean ? `Lower load ${this.placed + 1}/${GOAL} - leaning with the swing` : `Lower load ${this.placed + 1}/${GOAL} - wait for the pad`, act: () => this.tryLand() });
      }
      return;
    }
    this.blip.x = POST_X; this.blip.z = POST_Z;
    this.game.frameBlips.push(this.blip);
    if (Math.hypot(p.x - POST_X, p.z - POST_Z) < 12) {
      this.setHud(`LEAN LANDING - ${GOAL} loads pay ${PAY.gig} dollars`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle) {
        inter.offer({ id: 'crane-swing-start', x: POST_X, y: 1.3, z: POST_Z, r: 5, priority: 8, label: `Start lean landing - ${GOAL} loads, ${PAY.gig} dollars`, act: () => this.start() });
      }
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.removeTruck();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).craneSwingLoad;
  }
}
