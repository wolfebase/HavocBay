import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

// Rust Docks: the teal tanker jack-knifes on the pavement east of street
// x = -492. The fold IS the spill: loads only come off the rail while the
// trailer is folding, so you catch on the fold - never on the straight truck.
const CX = -480, CZ = -180;
const HITCH_X = -480, HITCH_Z = -180;
const LANE_X = -483.5; // west of this is the driving lane
const TRAIL_LEN = 7;
const DURATION = 150;
const N = 12;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _teal = new THREE.Color(0x1fa8a0);
const _rust = new THREE.Color(0xb8542a);
const _sodium = new THREE.Color(0xffb347);
const _dim = new THREE.Color(0x555a60);
const _mat4 = new THREE.Matrix4();

interface Load { x: number; z: number; yaw: number; state: 'stacked' | 'rolling' | 'caught' | 'lane'; age: number; }

function tinted(geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv'); // Match the vertex-coloured chamfered parts.
  _e.set(rx, ry, rz); _q.setFromEuler(_e); _m.compose(_p.set(x, y, z), _q, _s);
  g.applyMatrix4(_m);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  const col = new THREE.Color(color);
  for (let i = 0; i < n; i++) { cols[i * 3] = col.r; cols[i * 3 + 1] = col.g; cols[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

export class RustDocksTankerJackknife implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private trailer = new THREE.Group();
  private ring: ReturnType<typeof inst.add>;
  private loads: InstBatch;
  private loadList: Load[] = [];
  private truck: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private phase: 'fold' | 'hold' | 'unfold' | 'rest' = 'rest';
  private phaseT = 0;
  private fold = 0; // 0 straight, 1 fully jack-knifed
  private nextRelease = 0;
  private nextIdx = 0;
  private caught = 0;
  private clean = 0;
  private laneHits = 0;
  private jobPaid = false;
  private lampMat: THREE.MeshStandardMaterial;
  private ownGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffb347', size: 9 };

  constructor(private game: Game) {
    (game as any).rustDocksTankerJackknife = this;
    this.group.name = 'rust-docks-tanker-jackknife';
    this.liveGroup.name = 'rust-docks-tanker-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);

    // At rest: only the TANKER sign and one ring (radius <= 3 m).
    props.add(this.group, 'neon', { x: CX + 3.2, y: 3.6, z: CZ, rotY: -Math.PI / 2, text: 'TANKER', color: 0x1fd8c8 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffb347, owner: this.group });

    // Live-only dressing, all on the pavement east of x = -492.
    props.add(this.liveGroup, 'lamp', { x: -477.5, z: -188 });
    props.add(this.liveGroup, 'floodlight', { x: -477, z: -187.2, rotY: -Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: -478.5, z: -190.5, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.liveGroup, 'crates', { x: -477.2, z: -185 });
    props.add(this.liveGroup, 'barrier', { x: -481.5, z: -186, rotY: Math.PI / 2, color: 0xff8c2a });

    this.buildFront();
    this.buildTrailer();
    this.lampMat = mats.unique({ color: 0x442200, emissive: 0xffb347, emissiveIntensity: 1, roughness: 0.4 });
    const lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.12), this.lampMat);
    lampMesh.position.set(HITCH_X - 1.25, 1.05, HITCH_Z);
    lampMesh.userData.noBatch = true;
    this.liveGroup.add(lampMesh);

    this.loads = inst.batch('rust-tanker-load', N, { owner: this.liveGroup, color: 0xb8542a });
    this.loads.visible = false;
    for (let i = 0; i < N; i++) this.loadList.push({ x: HITCH_X, z: HITCH_Z, yaw: 0, state: 'stacked', age: 0 });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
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
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tinted(chamferBox(2.4, 1.5, 2.2, 0.06), 0x1fa8a0, HITCH_X, 1.15, HITCH_Z));
    parts.push(tinted(new THREE.BoxGeometry(1.9, 1.0, 0.25), 0x123f4a, HITCH_X - 1.05, 1.35, HITCH_Z));
    parts.push(tinted(new THREE.BoxGeometry(2.5, 0.35, 2.5), 0x3a3f45, HITCH_X, 0.35, HITCH_Z));
    parts.push(tinted(new THREE.CylinderGeometry(0.45, 0.45, 0.35, 12), 0x22262b, HITCH_X - 0.8, 0.45, HITCH_Z + 1.15, 0, 0, Math.PI / 2));
    parts.push(tinted(new THREE.CylinderGeometry(0.45, 0.45, 0.35, 12), 0x22262b, HITCH_X - 0.8, 0.45, HITCH_Z - 1.15, 0, 0, Math.PI / 2));
    parts.push(tinted(new THREE.BoxGeometry(0.18, 0.5, 1.8), 0xffb347, HITCH_X - 1.28, 1.0, HITCH_Z));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
    this.ownGeos.push(geo);
    this.liveGroup.add(mesh);
  }

  private buildTrailer() {
    const parts: THREE.BufferGeometry[] = [];
    // Tanker body along local +z, origin at the hitch.
    parts.push(tinted(new THREE.CylinderGeometry(1.05, 1.05, TRAIL_LEN, 14), 0x1fa8a0, 0, 1.35, TRAIL_LEN / 2 + 0.4, Math.PI / 2));
    parts.push(tinted(new THREE.CylinderGeometry(1.05, 1.05, 0.4, 14), 0x166e68, 0, 1.35, TRAIL_LEN + 0.6, Math.PI / 2));
    parts.push(tinted(new THREE.BoxGeometry(0.12, 0.7, TRAIL_LEN + 0.8), 0x8a5a3a, -1.15, 1.0, TRAIL_LEN / 2 + 0.4));
    parts.push(tinted(new THREE.BoxGeometry(0.12, 0.7, TRAIL_LEN + 0.8), 0x8a5a3a, 1.15, 1.0, TRAIL_LEN / 2 + 0.4));
    // Load rail on top: two posts + bar.
    parts.push(tinted(new THREE.BoxGeometry(0.1, 0.7, 0.1), 0xffb347, -0.9, 2.75, 1.2));
    parts.push(tinted(new THREE.BoxGeometry(0.1, 0.7, 0.1), 0xffb347, 0.9, 2.75, 1.2));
    parts.push(tinted(new THREE.BoxGeometry(0.1, 0.7, 0.1), 0xffb347, -0.9, 2.75, TRAIL_LEN + 0.6));
    parts.push(tinted(new THREE.BoxGeometry(0.1, 0.7, 0.1), 0xffb347, 0.9, 2.75, TRAIL_LEN + 0.6));
    parts.push(tinted(new THREE.BoxGeometry(1.9, 0.08, 0.08), 0xffb347, 0, 3.12, 1.2));
    parts.push(tinted(new THREE.BoxGeometry(1.9, 0.08, 0.08), 0xffb347, 0, 3.12, TRAIL_LEN + 0.6));
    parts.push(tinted(new THREE.BoxGeometry(0.08, 0.08, TRAIL_LEN), 0xffb347, -0.9, 3.12, TRAIL_LEN / 2 + 0.4));
    parts.push(tinted(new THREE.BoxGeometry(0.08, 0.08, TRAIL_LEN), 0xffb347, 0.9, 3.12, TRAIL_LEN / 2 + 0.4));
    // Axles + wheels.
    parts.push(tinted(new THREE.BoxGeometry(2.3, 0.18, 0.18), 0x22262b, 0, 0.5, TRAIL_LEN - 0.8));
    parts.push(tinted(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12), 0x22262b, -1.0, 0.45, TRAIL_LEN - 0.8, 0, 0, Math.PI / 2));
    parts.push(tinted(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12), 0x22262b, 1.0, 0.45, TRAIL_LEN - 0.8, 0, 0, Math.PI / 2));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
    this.ownGeos.push(geo);
    this.trailer.position.set(HITCH_X, 0, HITCH_Z);
    this.trailer.add(mesh);
    this.liveGroup.add(this.trailer);
  }

  private startSpill() {
    this.live = true; this.liveT = 0; this.phase = 'fold'; this.phaseT = 0;
    this.fold = 0; this.nextRelease = 0.8; this.nextIdx = 0;
    this.caught = 0; this.clean = 0; this.laneHits = 0; this.jobPaid = false;
    for (let i = 0; i < N; i++) this.loadList[i] = { x: HITCH_X, z: HITCH_Z, yaw: 0, state: 'stacked', age: 0 };
    this.liveGroup.visible = true;
    this.loads.visible = true;
    this.refreshLoads();
    if (!this.truck || this.truck.destroyed) {
      const v = this.game.spawnVehicle('truck', new THREE.Vector3(-476, 0.9, -168), Math.PI / 2, 0x1fa8a0);
      v.input.handbrake = true;
      this.truck = v;
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tanker spill called' });
    this.game.hud.toast('TANKER JACK-KNIFED', 'Catch loads only while it folds');
    this.snd('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.6);
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-tanker-jackknife', text: 'Catch loads while the tanker folds' });
  }

  private endSpill(ok: boolean) {
    const was = this.live;
    this.live = false; this.liveT = 0; this.phase = 'rest';
    this.liveGroup.visible = false;
    this.loads.visible = false;
    this.trailer.rotation.y = 0;
    this.setHud('');
    this.removeTruck();
    if (!was) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'rust-docks-tanker-jackknife' });
    this.game.hud.toast(ok ? 'FOLD CATCH CLEAN' : 'SPILL OVER', `${this.clean} fold catches - ${this.laneHits} in the lane`);
  }

  private removeTruck() {
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) this.game.removeVehicle(this.truck);
    this.truck = null;
  }

  private tailPos(): { x: number; z: number } {
    const a = this.fold * 0.9;
    return { x: HITCH_X + Math.sin(a) * (TRAIL_LEN + 0.6), z: HITCH_Z + Math.cos(a) * (TRAIL_LEN + 0.6) };
  }

  private stepPhase(d: number) {
    this.phaseT += d;
    if (this.phase === 'fold') {
      this.fold = Math.min(1, this.phaseT / 5);
      if (this.fold >= 1) { this.phase = 'hold'; this.phaseT = 0; }
    } else if (this.phase === 'hold') {
      if (this.phaseT >= 2) { this.phase = 'unfold'; this.phaseT = 0; }
    } else if (this.phase === 'unfold') {
      this.fold = Math.max(0, 1 - this.phaseT / 4);
      if (this.fold <= 0) { this.phase = this.nextIdx < N ? 'fold' : 'rest'; this.phaseT = 0; if (this.phase === 'fold') this.nextRelease = 0.8; }
    } else if (this.phaseT >= 2) { this.phase = 'fold'; this.phaseT = 0; this.nextRelease = 0.8; }
    this.trailer.rotation.y = this.fold * 0.9;
  }

  private stepLoads(d: number) {
    if (this.phase === 'fold' && this.nextIdx < N && this.phaseT >= this.nextRelease) {
      const t = this.tailPos();
      const dr = this.loadList[this.nextIdx++];
      dr.x = t.x; dr.z = t.z; dr.yaw = 0; dr.age = 0; dr.state = 'rolling';
      this.nextRelease += 1.1;
      this.snd('/assets/audio/kenney-digital-audio/splash_001.ogg', 0.35);
    }
    let changed = false;
    for (const dr of this.loadList) {
      if (dr.state !== 'rolling') continue;
      changed = true;
      dr.age += d;
      dr.x -= 1.35 * d;
      dr.z += 0.25 * d;
      dr.yaw += 1.4 * d;
      if (dr.x <= LANE_X) {
        dr.state = 'lane'; this.laneHits++;
        this.game.wanted.addHeat(15);
        this.game.hud.toast('LOAD IN THE LANE', '+15 heat');
        this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      } else if (dr.age > 6) dr.state = 'lane';
    }
    if (changed) this.refreshLoads();
    if (this.nextIdx >= N && !this.loadList.some((dr) => dr.state === 'rolling')) this.endSpill(this.clean >= 6);
  }

  private refreshLoads() {
    for (let i = 0; i < N; i++) {
      const dr = this.loadList[i];
      const vis = dr.state === 'rolling' || dr.state === 'caught' || dr.state === 'lane';
      _p.set(dr.x, 0.45, dr.z);
      _q.setFromEuler(_e.set(dr.yaw * 0.4, dr.yaw, 0));
      _m.compose(_p, _q, _s);
      this.loads.setMatrixAt(i, _m);
      this.loads.handles[i]?.setVisible(vis);
      _c.copy(dr.state === 'caught' ? _teal : dr.state === 'lane' ? _dim : dr.state === 'rolling' ? _rust : _sodium);
      this.loads.setColorAt(i, _c);
    }
  }

  private nearestRolling() {
    const p = this.game.player.position;
    let best: Load | null = null, bd = 36;
    for (const dr of this.loadList) {
      if (dr.state !== 'rolling') continue;
      const d = (p.x - dr.x) ** 2 + (p.z - dr.z) ** 2;
      if (d < bd) { bd = d; best = dr; }
    }
    return best;
  }

  private catchLoad() {
    const dr = this.nearestRolling();
    if (!dr || !this.live) return;
    if (this.phase === 'fold') {
      dr.state = 'caught'; this.caught++; this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'fold catch' });
      this.game.hud.toast('FOLD CATCH', `+${PAY.petty} dollars - ${this.clean} of 6`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
      if (this.clean >= 6 && !this.jobPaid) {
        this.jobPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six fold catches' });
        this.game.hud.toast('SIX FOLD CATCHES', `Bonus +${PAY.job} dollars`);
      }
    } else {
      dr.state = 'caught'; this.caught++;
      this.liveT += 10;
      this.game.hud.toast('STRAIGHT CATCH', 'Costs 10 seconds - catch on the fold');
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
    this.refreshLoads();
    if (this.nextIdx >= N && !this.loadList.some((d) => d.state === 'rolling')) this.endSpill(this.clean >= 6);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    this.group.visible = !far;
    if (far) return;

    if (this.live) {
      this.liveT += d;
      this.stepPhase(d);
      this.stepLoads(d);
      if (!this.live) { this.setHud(''); return; }
      this.lampMat.emissiveIntensity = this.phase === 'fold' ? 1.6 + Math.sin(this.game.time * 9) * 1.2 : 0.7 + Math.sin(this.game.time * 3) * 0.3;
      if (this.liveT >= DURATION) { this.endSpill(this.clean >= 6); return; }
      this.game.frameBlips.push(this.blip);
      this.setHud(`Fold catch ${this.clean}/6 - ${this.caught} caught, ${this.laneHits} in lane, ${Math.max(0, Math.ceil(DURATION - this.liveT))}s`);
    } else {
      this.setHud('');
    }

    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    if (this.live && this.nearestRolling()) {
      const dr = this.nearestRolling()!;
      interact.offer({ id: 'rust-docks-tanker-catch', x: dr.x, y: 1, z: dr.z, r: 5, priority: 5,
        label: this.phase === 'fold' ? `Catch the load on the fold - ${PAY.petty} dollars` : 'Catch the load (straight: costs 10 s)', act: () => this.catchLoad() });
    } else if (!this.live && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      interact.offer({ id: 'rust-docks-tanker-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, label: 'Start the tanker spill', act: () => this.startSpill() });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, phase: this.phase, fold: Math.round(this.fold * 100) / 100, caught: this.caught, clean: this.clean, laneHits: this.laneHits, liveT: Math.round(this.liveT) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeTruck();
    this.loads.dispose();
    this.ring.remove();
    this.lampMat.dispose();
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rustDocksTankerJackknife;
  }
}

if (!inst.hasKind('rust-tanker-load')) {
  const geo = new THREE.CylinderGeometry(0.32, 0.32, 0.9, 12).toNonIndexed();
  inst.defineKind('rust-tanker-load', geo, mats.unique({ color: 0xb8542a, roughness: 0.55, metalness: 0.45 }));
}
