import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -560, CZ = 483; // south field x -645..-505, z 456..510, ground y 0
const NEAR = 300;
const DURATION = 150;
const GOAL = 6;
const FRONT_X = -556, FRONT_Z = 483; // east face of the tower, 14 m off the -574 road
const RAMP_X = -560;
const RAMP_Z_LOW = 497, RAMP_Z_HIGH = 469, RAMP_H = 3.6;
const RAMP_LEN = RAMP_Z_LOW - RAMP_Z_HIGH;
const RAMP_ANG = Math.atan2(RAMP_H, RAMP_LEN);
const PERIOD = 4.2; // seconds per pump cycle: pumping, then a stall
const CAR_X = -567.5, CAR_Z = 462; // kerb bay, 6.5 m off the -574 road centre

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

export class DocksContainerSurfTower implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private lampMat: THREE.MeshStandardMaterial;
  private waterMat: THREE.MeshBasicMaterial;
  private lampHead: THREE.Mesh | null = null;
  private water: THREE.Mesh | null = null;
  private board: THREE.Mesh | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FRONT_X, z: FRONT_Z, color: '#2fe8d0', size: 8 };
  private car: Vehicle | null = null;
  private state: 'idle' | 'active' = 'idle';
  private rides = 0;
  private timeLeft = 0;
  private rideCd = 0;
  private lastPump = false;
  private lastWaterOp = -1;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).docksContainerSurfTower = this;
    this.group.name = 'docks-container-surf-tower';
    this.lampMat = mats.unique({ color: 0x334433, emissive: 0x2fe8d0, emissiveIntensity: 1.6, roughness: 0.5 });
    this.waterMat = mats.uniqueBasic({ color: 0x35d8ff, transparent: true, opacity: 0.75, depthWrite: false });
    this.build();
    this.game.gfx.scene.add(this.group);
    this.spawnCar();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, rides: this.rides, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0, pumping: this.lastPump, hasCar: !!this.car };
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
    const mat = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.3 });
    const p: THREE.BufferGeometry[] = [];
    // Pad and rust tower legs with cross braces.
    p.push(part(new THREE.BoxGeometry(9, 0.3, 12), CX, 0.15, CZ, 0x4a4238));
    p.push(part(new THREE.BoxGeometry(9.2, 0.14, 0.5), CX, 0.32, CZ - 5.5, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(9.2, 0.14, 0.5), CX, 0.32, CZ + 5.5, 0x2fe8d0));
    for (const [lx, lz] of [[-3.5, -6], [-3.5, 6], [2.5, -6], [2.5, 6]] as const) {
      p.push(part(new THREE.BoxGeometry(0.6, 7, 0.6), CX + lx, 3.5, CZ + lz, 0xb85a14));
    }
    for (const y of [2.4, 4.4, 6.2]) {
      p.push(part(new THREE.BoxGeometry(6.4, 0.35, 0.35), CX - 0.5, y, CZ - 6, 0x8f5a0e));
      p.push(part(new THREE.BoxGeometry(6.4, 0.35, 0.35), CX - 0.5, y, CZ + 6, 0x8f5a0e));
      p.push(part(new THREE.BoxGeometry(0.35, 0.35, 12.3), CX - 3.5, y, CZ, 0x2fe8d0));
      p.push(part(new THREE.BoxGeometry(0.35, 0.35, 12.3), CX + 2.5, y, CZ, 0x8f5a0e));
    }
    // Teal surf-tower front, facing east (+x) toward the show camera.
    p.push(part(new THREE.BoxGeometry(0.5, 6.6, 11), FRONT_X - 0.25, 3.45, CZ, 0x0f6f6e));
    p.push(part(new THREE.BoxGeometry(0.2, 0.5, 11.1), FRONT_X + 0.05, 6.55, CZ, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(0.2, 0.5, 11.1), FRONT_X + 0.05, 0.55, CZ, 0xd85a12));
    p.push(part(new THREE.BoxGeometry(1.4, 0.45, 12), CX - 0.5, 7.05, CZ, 0x39434e));
    p.push(part(new THREE.BoxGeometry(0.3, 1.5, 3.4), FRONT_X + 0.05, 3.4, CZ, 0x8a3b22)); // front door
    p.push(part(new THREE.BoxGeometry(0.15, 0.9, 0.15), FRONT_X + 0.3, 3.4, CZ, 0xffd23f)); // door handle
    // Lamp housing and pump housing at the top of the ramp.
    p.push(part(new THREE.BoxGeometry(0.5, 0.6, 0.6), FRONT_X + 0.1, 4.0, CZ, 0x222222));
    p.push(part(new THREE.BoxGeometry(2.6, 1.4, 2.2), RAMP_X, 4.3, RAMP_Z_HIGH, 0xb85a14));
    p.push(part(new THREE.CylinderGeometry(0.35, 0.35, 1.6, 8), RAMP_X, 4.3, RAMP_Z_HIGH - 1.6, 0x39434e, Math.PI / 2));
    p.push(part(new THREE.BoxGeometry(2.8, 0.3, 2.4), RAMP_X, 3.55, RAMP_Z_HIGH, 0x2fe8d0));
    // Pump ramp: one inclined deck, two side rails, support posts.
    const cy = RAMP_H / 2 + 0.35, cz = (RAMP_Z_LOW + RAMP_Z_HIGH) / 2;
    p.push(part(new THREE.BoxGeometry(3.2, 0.25, RAMP_LEN + 1), RAMP_X, cy, cz, 0x7a4a1e, RAMP_ANG));
    p.push(part(new THREE.BoxGeometry(0.25, 0.7, RAMP_LEN + 1), RAMP_X - 1.7, cy + 0.35, cz, 0x2fe8d0, RAMP_ANG));
    p.push(part(new THREE.BoxGeometry(0.25, 0.7, RAMP_LEN + 1), RAMP_X + 1.7, cy + 0.35, cz, 0x2fe8d0, RAMP_ANG));
    for (const [pz, ph] of [[494, 1.0], [483, 1.9], [472, 3.2]] as const) {
      for (const px of [RAMP_X - 1.4, RAMP_X + 1.4]) p.push(part(new THREE.BoxGeometry(0.35, ph, 0.35), px, ph / 2, pz, 0x6a6f76));
    }
    const mesh = this.merge(p, mat);
    if (mesh) { mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh); }
    // Front lamp on its own unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.3, 10, 8);
    this.geos.push(lampGeo);
    this.lampHead = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampHead.position.set(FRONT_X + 0.35, 4.0, CZ);
    this.group.add(this.lampHead);
    // Water sheet on the ramp, visible only while the pump runs.
    const waterGeo = new THREE.PlaneGeometry(2.2, RAMP_LEN);
    waterGeo.rotateX(-Math.PI / 2);
    this.geos.push(waterGeo);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.rotation.x = RAMP_ANG;
    this.water.position.set(RAMP_X, cy + 0.16, cz);
    this.group.add(this.water);
    // The surfboard rides the ramp while it pumps.
    const boardGeo = tint(flat(new THREE.BoxGeometry(0.55, 0.12, 1.9)), 0x2fe8d0);
    this.geos.push(boardGeo);
    this.board = new THREE.Mesh(boardGeo, mat);
    this.board.rotation.x = RAMP_ANG;
    this.group.add(this.board);
    try {
      props.add(this.group, 'neon', { x: FRONT_X + 0.4, y: 5.7, z: CZ, rotY: Math.PI / 2, text: 'SURF', color: 0x2fe8d0 });
      props.add(this.group, 'lamp', { x: -550, z: 470 });
      props.add(this.group, 'floodlight', { x: -566, z: 470, rotY: Math.PI / 2 });
      props.add(this.group, 'cones', { x: -553, z: 479, rotY: Math.PI / 2 });
      props.add(this.group, 'crates', { x: -563, z: 475, rotY: 0.3 });
      props.add(this.group, 'stall', { x: -552, z: 475, rotY: Math.PI / 2, text: 'PUMP RIDE', color: 0x2fe8d0 });
    } catch { /* dressing is optional */ }
    this.ring = inst.add('ring', { x: FRONT_X, y: 0.06, z: CZ, scale: 2.5, color: 0x2fe8d0, owner: this.group });
  }

  private spawnCar() {
    try {
      if (!this.game.spawnVehicle) return;
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pumpPhase(): { pumping: boolean; progress: number } {
    const rain = (this.game as any).weather?.raining === true;
    const end = rain ? 0.5 : 0.65; // rain stalls the pump sooner
    const ph = (this.game.time % PERIOD) / PERIOD;
    if (ph < end) return { pumping: true, progress: ph / end };
    return { pumping: false, progress: 1 - (ph - end) / (1 - end) };
  }

  private start() {
    if (this.state === 'active') return;
    if (this.game.player?.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Ride the pump on foot'); return; }
    if (!charge(this.game, PAY.petty, 'surf tower pump ride')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a pump ride`);
      return;
    }
    this.state = 'active';
    this.rides = 0; this.timeLeft = DURATION; this.rideCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-container-surf-tower', text: `Ride the pump ${GOAL} times` });
    this.game.hud.toast('RIDE THE PUMP', `Tap only while the ramp pumps - ${GOAL} clean rides bank`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private stop(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'surf tower pump banked' });
      if (this.game.wanted) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-container-surf-tower' });
      this.game.hud.toast('PUMP BANKED', `${GOAL} clean rides - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-container-surf-tower' });
      this.game.hud.toast('PUMP OVER', why || 'Out of time');
    }
  }

  private tryRide() {
    if (this.state !== 'active' || this.rideCd > 0) return;
    this.rideCd = 0.8;
    if (this.lastPump) {
      this.rides++;
      this.game.hud.toast(`PUMP RIDE ${this.rides}/${GOAL}`, 'Clean - rode the pump uphill');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.rides >= GOAL) this.stop(true);
      return;
    }
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('PUMP STALLED', '-10 seconds - tap only while it pumps');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.stop(false, 'Out of time');
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx?.camera?.position;
    if (!cam || Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The pump is always cycling: the board rides uphill while it pumps, slides back on a stall.
    const { pumping, progress } = this.pumpPhase();
    if (this.board) this.board.position.set(RAMP_X, 0.45 + RAMP_H * progress, RAMP_Z_LOW - RAMP_LEN * progress);
    if (pumping !== this.lastPump) {
      this.lastPump = pumping;
      this.lampMat.emissive.setHex(pumping ? 0x2fe8d0 : 0xff5533);
    }
    this.lampMat.emissiveIntensity = pumping ? 1.6 + Math.sin(this.game.time * 6) * 0.55 : 0.45 + Math.sin(this.game.time * 2) * 0.15;
    const op = pumping ? 0.75 : 0.25;
    if (Math.abs(op - this.lastWaterOp) > 0.01) { this.lastWaterOp = op; if (this.waterMat) this.waterMat.opacity = op; }
    if (this.state === 'active') {
      this.timeLeft -= d;
      this.rideCd = Math.max(0, this.rideCd - d);
      if (this.timeLeft <= 0) { this.stop(false, 'Out of time'); return; }
      if (this.game.dead) { this.stop(false, 'Run over'); return; }
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`PUMP RIDE ${this.rides}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${pumping ? 'PUMPING - ride now' : 'STALLED - wait'}`);
      this.blip.x = FRONT_X; this.blip.z = FRONT_Z;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player?.position;
      if (p && !this.game.player.vehicle && Math.hypot(p.x - FRONT_X, p.z - FRONT_Z) < 6) {
        (this.game as any).interact?.offer({ id: 'docks-surf-pump-ride', x: FRONT_X, y: 1.3, z: FRONT_Z, r: 6, priority: 9, label: pumping ? `Ride the pump ${this.rides + 1}/${GOAL} - pumping now` : `Ride the pump ${this.rides + 1}/${GOAL} - stalled, wait`, act: () => this.tryRide() });
      }
      return;
    }
    const p = this.game.player?.position;
    if (p && !this.game.dead && Math.hypot(p.x - FRONT_X, p.z - FRONT_Z) < 12) {
      this.setHud(`PUMP RIDE - ${GOAL} rides pay ${PAY.job} dollars`);
      if (!this.game.player.vehicle) {
        (this.game as any).interact?.offer({ id: 'docks-surf-pump-start', x: FRONT_X, y: 1.3, z: FRONT_Z, r: 5, priority: 8, label: `Start pump ride - ${GOAL} rides, ${PAY.petty} dollars`, act: () => this.start() });
      }
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    if (this.car && this.game.player?.vehicle !== this.car && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.waterMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).docksContainerSurfTower;
  }
}
