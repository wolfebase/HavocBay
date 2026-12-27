/**
 * S4201 - Midline Crane Swing, lean rebuild. A steel crane front on the
 * pavement west of street x = 164 (pad at 152, 12) hangs a load from its
 * hook. The lean IS the swing: the hook only swings while the load leans
 * off-centre, so you catch the lean, never the crane. One offer starts a
 * 150 s swing for PAY.petty; tap to catch only while the load leans. A
 * level-load catch costs 10 s. Six clean catches bank PAY.job. Catching
 * from a lane drops the load in traffic: +15 heat via game.wanted.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 152, CZ = 12;
const NEAR = 300;
const DURATION = 150;
const NEED = 6;
const AMP = 0.38; // rad, ~22 degrees at the lean peaks
const OMEGA = 1.05; // rad/s, ~6 s lean cycle
const LEAN_MIN = 0.55; // |sin phase| above this = leaning, catchable
const PIVOT = new THREE.Vector3(153.5, 9, 12); // hook rail, east end of the jib
const CABLE_LEN = 7.1; // pivot to hook: level load sits at y ~0.9, foot clear of the ground
const OP_X = 150.5, OP_Z = 14.5; // offer spot, on the pavement
const KERB_X = 157.2, KERB_Z = 20.5; // parked car, kerb bay 6.8 m off x=164

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class MidlineCraneSwing implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // crane, swing, props and car: live runs only
  private swing = new THREE.Group(); // pivot at the hook rail: rotates the lean
  private steel = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.55 });
  private cableMat = mats.std({ color: 0x2b2f36, roughness: 0.45, metalness: 0.7 });
  private lampMat = mats.unique({ color: 0x331f00, emissive: 0xffb400, emissiveIntensity: 0.4, roughness: 0.4 });
  private lamp!: THREE.Mesh;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb400', size: 10 };
  private parked: Vehicle | null = null;
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private phase = Math.PI / 2;
  private lean = 0; // |sin phase|, 0 level to 1 at full lean
  private disposed = false;

  constructor(private game: Game) {
    (game as any).midlineCraneSwing = this;
    this.group.name = 'midline-crane-swing';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.buildCrane();
    this.buildSwing();
    // At rest: only the CRANE sign and one ring (3 m across) at (152, 12).
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffb400, owner: this.group });
    props.add(this.group, 'neon', { x: 155.2, y: 4.6, z: CZ, text: 'CRANE', color: 0xffb400, rotY: Math.PI / 2 });
    // Live-run props only, on the pavement west of the kerb (x < 155).
    props.add(this.liveGroup, 'lamp', { x: 146.5, z: CZ + 4.5 });
    props.add(this.liveGroup, 'floodlight', { x: 146.5, z: CZ + 6, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: 147, z: CZ + 8, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'crates', { x: 147.5, z: CZ + 2.5, rotY: 0.2 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'midline-crane', name: 'CRANE SWING', glyph: 'C', bg: '#b8860b',
        rows: () => [
          { t: 'Midline Crane Swing', s: this.live ? `Lean ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : 'Catch the lean, never the crane', c: '#ffb400' },
          { t: this.live ? 'Tap while the load leans' : 'Start the lean swing', s: this.live ? 'A level catch costs 10 s' : `${PAY.petty} dollars entry, ${NEED} clean pays ${PAY.job}`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, lean: Math.round(this.lean * 100) / 100, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0 };
  }

  private buildCrane() {
    const p: THREE.BufferGeometry[] = [];
    const mx = 149, mz = CZ; // mast base, pavement
    // Front: chassis, cab facing the street (+x), wheels, outriggers.
    p.push(part(new THREE.BoxGeometry(4.6, 0.8, 3.2), 0xd8a020, mx, 0.7, mz));
    p.push(part(new THREE.BoxGeometry(4.6, 0.22, 3.2), 0x8a6410, mx, 1.22, mz));
    p.push(part(new THREE.BoxGeometry(1.6, 1.4, 1.9), 0x22455e, mx + 1.3, 2.1, mz + 0.15));
    p.push(part(new THREE.BoxGeometry(1.65, 0.7, 1.95), 0x9fd8e8, mx + 1.3, 2.6, mz + 0.15));
    p.push(part(new THREE.BoxGeometry(0.15, 1.0, 1.6), 0x3a3e44, mx + 2.15, 1.9, mz + 0.15)); // front grille plate
    for (const [wx, wz] of [[mx - 1.7, mz - 1.05], [mx + 1.7, mz - 1.05], [mx - 1.7, mz + 1.05], [mx + 1.7, mz + 1.05]] as const)
      p.push(part(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 12), 0x1c1c1e, wx, 0.55, wz, Math.PI / 2, 0, 0));
    for (const dz of [-2.2, 2.2]) {
      p.push(part(new THREE.BoxGeometry(1.4, 0.22, 0.3), 0x5a5f66, mx - 2.6, 0.45, mz + dz));
      p.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x3a3e44, mx - 3.4, 0.25, mz + dz));
    }
    // Mast: twin rails, braces, foot and head.
    for (const dx of [-0.55, 0.55]) p.push(part(new THREE.BoxGeometry(0.32, 7.6, 0.32), 0xe8b01e, mx + dx, 5.2, mz));
    for (let i = 0; i < 5; i++) {
      const y = 2.4 + i * 1.3;
      p.push(part(new THREE.BoxGeometry(1.4, 0.18, 0.18), 0xb98a12, mx, y, mz));
      p.push(part(new THREE.BoxGeometry(1.35, 0.16, 0.16), 0xb98a12, mx, y + 0.62, mz, 0, 0, i % 2 ? 0.7 : -0.7));
    }
    p.push(part(new THREE.BoxGeometry(1.8, 0.5, 1.8), 0x8a6410, mx, 9.05, mz));
    // One crane arm (jib) east to the hook rail, counter-jib, counterweight, beacon.
    p.push(part(new THREE.BoxGeometry(6.4, 0.5, 0.5), 0xe8b01e, mx + 3.2, 9.15, mz));
    p.push(part(new THREE.BoxGeometry(6.4, 0.22, 0.22), 0xb98a12, mx + 3.2, 8.55, mz - 0.35));
    p.push(part(new THREE.BoxGeometry(6.4, 0.22, 0.22), 0xb98a12, mx + 3.2, 8.55, mz + 0.35));
    p.push(part(new THREE.BoxGeometry(3.2, 0.4, 0.4), 0xe8b01e, mx - 1.6, 9.05, mz));
    p.push(part(new THREE.BoxGeometry(1.5, 1.4, 1.0), 0x4a4e55, mx - 3.1, 8.4, mz));
    p.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0xff7722, PIVOT.x, PIVOT.y + 0.85, PIVOT.z));
    const mesh = merged(p, this.steel);
    if (mesh) this.liveGroup.add(mesh);
  }

  private buildSwing() {
    this.swing.position.copy(PIVOT);
    this.liveGroup.add(this.swing);
    // Cable: unit cylinder, stretched down from the pivot.
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 8), this.cableMat);
    cable.position.y = -CABLE_LEN / 2;
    cable.scale.y = CABLE_LEN;
    this.swing.add(cable);
    // Hook rail trolley at the pivot: bar + two wheels riding the jib.
    const rail: THREE.BufferGeometry[] = [];
    rail.push(part(new THREE.BoxGeometry(0.7, 0.3, 2.4), 0x3a3e44, 0, 0.05, 0));
    rail.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), 0x5a5f66, 0, -0.25, -0.9));
    rail.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), 0x5a5f66, 0, -0.25, 0.9));
    const railMesh = merged(rail, this.steel);
    if (railMesh) this.swing.add(railMesh);
    // Hook + load hanging from the cable end, built in one merged mesh.
    const lp: THREE.BufferGeometry[] = [];
    lp.push(part(new THREE.BoxGeometry(0.55, 0.55, 0.3), 0x22252a, 0, -CABLE_LEN - 0.3, 0));
    lp.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.7, 10), 0x3a3e44, 0.22, -CABLE_LEN - 0.8, 0, 0, 0, Math.PI / 2.6));
    lp.push(part(new THREE.BoxGeometry(1.9, 1.0, 1.3), 0xb98a12, 0, -CABLE_LEN - 1.0, 0)); // amber load crate, bottom at y 0.4
    lp.push(part(new THREE.BoxGeometry(1.95, 0.18, 1.35), 0x8a6410, 0, -CABLE_LEN - 1.45, 0)); // load foot trim
    lp.push(part(new THREE.BoxGeometry(1.0, 0.35, 0.9), 0x5a5f66, 0.3, -CABLE_LEN - 0.55, 0)); // strap crate on the hook
    const load = merged(lp, this.steel);
    if (load) this.swing.add(load);
    // Hook lamp: the one moving light, pulses only while the load leans.
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
    this.lamp.position.set(0, -CABLE_LEN - 0.3, 0.25);
    this.swing.add(this.lamp);
  }

  private spawnParkedCar() {
    if (this.parked && !this.parked.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      this.parked = this.game.spawnVehicle(kind, new THREE.Vector3(KERB_X, 0.9, KERB_Z), Math.PI / 2, 0xffb400);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  private despawnParked() {
    const c = this.parked;
    this.parked = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'midline crane swing')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.timeLeft = DURATION; this.clean = 0; this.phase = Math.PI / 2; this.lean = 1;
    this.liveGroup.visible = true;
    this.spawnParkedCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-crane-swing', text: 'Catch the lean - 6 clean' });
    this.game.hud.toast('CRANE SWING', `Catch the lean - ${NEED} clean pays ${PAY.job} dollars`);
    this.ring?.setColor(0xffb400);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private catchLean() {
    if (!this.live) return;
    const p = this.game.player.position;
    const inLane = p.x > 155.6; // road lanes are 9 m either side of x = 164
    if (inLane) {
      try { this.game.wanted.addHeat(15); } catch { /* heat optional */ }
      this.game.hud.toast('LOAD IN THE LANE', 'Dropped in traffic - +15 heat');
      this.ring?.setColor(0xff4433);
      return;
    }
    if (this.lean >= LEAN_MIN) {
      this.clean++;
      this.game.hud.toast('LEAN CAUGHT', `${this.clean} of ${NEED} - the load is yours`);
      this.ring?.setColor(0x3cdc5a);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
      if (this.clean >= NEED) this.finish();
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('LEVEL LOAD', 'No lean to catch - 10 s lost');
      this.ring?.setColor(0xff4433);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
    }
  }

  private finish() {
    this.live = false;
    this.liveGroup.visible = false;
    this.despawnParked();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'midline crane swing - six lean catches' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'midline-crane-swing' });
    this.game.hud.toast('SIX LEANS BANKED', `+${PAY.job} dollars`);
    this.ring?.setColor(0xffb400);
    this.setHud('');
  }

  stop(win: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.despawnParked();
    if (!win) this.game.bus.emit('mission', { kind: 'fail', id: 'midline-crane-swing' });
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.live) {
      this.phase += d * OMEGA;
      this.lean = Math.abs(Math.sin(this.phase));
      this.swing.rotation.x = AMP * Math.sin(this.phase);
      this.timeLeft -= d;
      const leaning = this.lean >= LEAN_MIN;
      this.lampMat.emissiveIntensity = leaning ? 1.6 + Math.sin(this.game.time * 14) * 0.7 : 0.35;
      const txt = `LEAN ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s${leaning ? ' - LEANING, CATCH IT' : ' - level'}`;
      this.setHud(txt);
      if (this.timeLeft <= 0) { this.stop(false); this.game.hud.toast('SWING OVER', `${this.clean} clean catches - no bonus`); }
    } else {
      // At rest: load hangs level, hook lamp dim, only the ring and sign show life.
      this.swing.rotation.x *= Math.max(0, 1 - d * 4);
      if (Math.abs(this.swing.rotation.x) < 0.002) this.swing.rotation.x = 0;
      this.lean = 0;
      this.lampMat.emissiveIntensity = 0.35;
      this.setHud('');
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    if (!this.live) {
      if ((p.x - OP_X) ** 2 + (p.z - OP_Z) ** 2 < 25)
        interact.offer({ id: 'midline-crane-start', x: OP_X, y: 1, z: OP_Z, r: 5, priority: 4, label: `Start the lean swing - ${PAY.petty} dollars, ${NEED} clean pays ${PAY.job}`, act: () => this.start() });
    } else if ((p.x - PIVOT.x) ** 2 + (p.z - PIVOT.z) ** 2 < 25) {
      const leaning = this.lean >= LEAN_MIN;
      interact.offer({ id: 'midline-crane-catch', x: PIVOT.x, y: 1, z: PIVOT.z, r: 5, priority: 8, label: leaning ? 'CATCH THE LEAN!' : 'Wait for the lean', act: () => this.catchLean() });
    }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.despawnParked();
    this.ring?.remove(); this.ring = null;
    this.lampMat.dispose();
    this.despawnParked();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).midlineCraneSwing;
  }
}
