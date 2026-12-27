/**
 * S3955 — Sunset Shore Parasailing, the shadow rebuild. Hut front on the
 * west sidewalk at (152, 369) facing the street x = 164, coral tower at
 * (164, 520) on the beach, ground y 0. The Shadow Landing costs PAY.petty
 * and flies 120 s: you loop around the tower and the only thing that
 * counts is your shadow. Tap DESCEND while your shadow falls inside the
 * landing ring for a clean landing (-5.5 m); descend with the shadow
 * outside and you lose 10 s. Six clean landings bank PAY.job.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const HX = 152, HZ = 369; // hut centre (east face on the kerb, x = 155)
const DOOR_RING = { x: 153.5, z: HZ + 2.4 }; // 2.2 m ring on the sidewalk by the south door (road x = 164, kerb at 155)
const TX = 164, TZ = 520; // tower on the beach
const TOWER_H = 28;
const FLIGHT_TIME = 120, START_H = 33, DROP = 5.5, RING_R = 7, LOOP_R = 36;
const SHIRTS = [0xff6a1a, 0x2456d6, 0x2fa84f, 0xf2b705, 0xff3b6a, 0x26c6d9];
const CANOPY_COLS = [0xff5a2a, 0xffd23f, 0x26c6d9, 0xff7a1a];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

export class Parasailing implements System {
  static anchor = { x: 164, z: 444, r: 260 };
  static spot = [152, 2, 506, 164, 16, 520];
  private group = new THREE.Group();
  private people!: THREE.InstancedMesh;
  private canopies!: THREE.InstancedMesh;
  private drum!: THREE.Mesh;
  private lamp!: THREE.Mesh;
  private shadowRing!: THREE.Mesh;
  private glow = mats.unique({ color: 0x222222, emissive: 0xffc23f, emissiveIntensity: 1.2 });
  private doorRing!: InstHandle;
  private shadowMark!: InstHandle;
  private parked: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private mode: 'idle' | 'fly' | 'land' = 'idle';
  private modeT = 0; private flightLeft = 0;
  private px = TX + LOOP_R; private py = 1.5; private pz = TZ;
  private angle = 0; private loopR = LOOP_R; private yaw = 0; private clean = 0;
  private ringX = TX; private ringZ = TZ + 20;
  private sx = 0; private sz = 0; private shOx = 0; private shOz = 0; private shadowIn = false;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).parasailing = this;
    this.group.name = 'parasailing';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.buildKit();
    this.buildPeople();
    this.buildCanopies();
    this.buildProps();
    this.buildRingAndLamp();
    this.doorRing = inst.add('ring', { x: DOOR_RING.x, y: 0.06, z: DOOR_RING.z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.shadowMark = inst.add('shadow', { x: TX, y: 0.05, z: TZ, scale: 2.4, owner: this.group, visible: false });
    this.spawnParkedCar();
    game.gfx.scene.add(this.group);
  }

  private spawnParkedCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      this.parked = this.game.spawnVehicle(kind, new THREE.Vector3(157.5, 0.9, 388), Math.PI, 0x26c6d9);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  dispose() {
    this.disposed = true;
    if (this.mode !== 'idle') { this.mode = 'idle'; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); }
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) { try { this.game.removeVehicle(this.parked); } catch { /* already gone */ } }
    this.parked = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.doorRing?.remove();
    this.shadowMark?.remove();
    this.glow.dispose();
    this.hud?.remove();
    delete (this.game as any).parasailing;
  }

  busy() { return this.mode !== 'idle'; }
  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, flying: this.mode === 'fly', mode: this.mode,
      shadowIn: this.shadowIn, clean: this.clean, timeLeft: Math.max(0, Math.round(this.flightLeft)),
      altitude: +Math.max(0, this.py).toFixed(1), x: +this.px.toFixed(1), z: +this.pz.toFixed(1),
      shadowX: +this.sx.toFixed(1), shadowZ: +this.sz.toFixed(1), ringX: +this.ringX.toFixed(1), ringZ: +this.ringZ.toFixed(1) };
  }

  private wind(): { x: number; z: number } {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') return w;
    return { x: 0.4, z: 0 };
  }
  private raining() { const w = (this.game as any).weather; return w?.raining === true || w?.name === 'storm' || w?.name === 'rain'; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const coral = 0xff6a4a, stucco = 0xf2e6c8, cream = 0xe8dcc0, dark = 0x3a3f4a, steel = 0x8a8f99;
    parts.push(part(new THREE.BoxGeometry(6.4, 0.3, 10.4), HX, 0.15, HZ, 0, 0, 0, 0xb8a888));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 10), HX - 3, 1.3, HZ, 0, 0, 0, stucco));
    parts.push(part(new THREE.BoxGeometry(6, 2.6, 0.2), HX, 1.3, HZ - 5, 0, 0, 0, stucco));
    parts.push(part(new THREE.BoxGeometry(6, 2.6, 0.2), HX, 1.3, HZ + 5, 0, 0, 0, stucco));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 10), HX + 3, 1.3, HZ, 0, 0, 0, 0xffd9a0));
    parts.push(part(new THREE.BoxGeometry(6.8, 0.25, 10.8), HX, 2.75, HZ, 0, 0, 0, coral));
    parts.push(part(new THREE.BoxGeometry(6.2, 0.12, 10.2), HX, 2.95, HZ, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.15, 2.1, 1.3), HX + 3.1, 1.05, HZ + 2.4, 0, 0, 0, 0x5a4632));
    parts.push(part(new THREE.BoxGeometry(0.15, 1.1, 2.2), HX + 3.1, 1.55, HZ - 2.2, 0, 0, 0, 0x9fd8ff));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.9, 4.4), HX + 2.6, 1.05, HZ, 0, 0, 0, 0x8a6a42));
    parts.push(part(new THREE.BoxGeometry(0.25, 0.5, 5.2), HX + 3.15, 2.35, HZ, 0, 0, 0, 0x1a2a3a));
    const by = 0;
    parts.push(part(new THREE.BoxGeometry(14, 0.3, 14), TX, 0.15, TZ, 0, 0, 0, 0x8d8d92));
    for (const [x0, z0, x1, z1] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]] as const) {
      parts.push(beam(TX + x0 * 3.2, by, TZ + z0 * 3.2, TX + x1 * 1.5, by + TOWER_H, TZ + z1 * 1.5, 0.18, coral));
    }
    for (let li = 0; li < 4; li++) {
      const y = li * 7, h = 3.2 - 1.7 * (y / TOWER_H), y2 = y + 7, h2 = 3.2 - 1.7 * (y2 / TOWER_H);
      for (const [ax, az] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        parts.push(beam(TX + ax * h, by + y, TZ + az * h, TX + az * h, by + y, TZ + -ax * h, 0.1, steel));
        if (li % 2 === 0) parts.push(beam(TX + ax * h, by + y, TZ + az * h, TX + az * h2, by + y2, TZ + -ax * h2, 0.07, dark));
      }
    }
    parts.push(part(new THREE.BoxGeometry(4.4, 0.35, 4.4), TX, TOWER_H - 0.2, TZ, 0, 0, 0, 0x6a6f7a));
    parts.push(part(new THREE.BoxGeometry(4.8, 0.25, 4.8), TX, TOWER_H + 0.1, TZ, 0, 0, 0, 0x9a9aa0));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.12, 0.12), TX, TOWER_H + 0.8, TZ - 2.4, 0, 0, 0, coral));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.12, 0.12), TX, TOWER_H + 0.8, TZ + 2.4, 0, 0, 0, coral));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 3.4), TX - 2.4, TOWER_H + 0.8, TZ, 0, 0, 0, coral));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 3.4), TX + 2.4, TOWER_H + 0.8, TZ, 0, 0, 0, coral));
    parts.push(part(new THREE.BoxGeometry(3.2, 2.4, 2.6), TX + 4.6, 1.2, TZ + 1, 0, 0, 0, cream));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.25, 3.0), TX + 4.6, 2.55, TZ + 1, 0, 0, 0, coral));
    parts.push(part(new THREE.BoxGeometry(1.4, 0.9, 0.15), TX + 4.6, 1.6, TZ + 2.4, 0, 0, 0, 0x9fd8ff));
    for (let i = 0; i <= 6; i++) {
      parts.push(part(new THREE.BoxGeometry(2.4, 0.18, 2), TX, 0.55, TZ + 7 + i * 2, 0, 0, 0, 0xa07a4a));
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 1.6, 6), TX - 1.1, 0.3, TZ + 7 + i * 2, 0, 0, 0, dark));
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 1.6, 6), TX + 1.1, 0.3, TZ + 7 + i * 2, 0, 0, 0, dark));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25, side: THREE.DoubleSide }));
    kit.name = 'parasail-kit'; kit.castShadow = false; kit.receiveShadow = true;
    this.group.add(kit);
    const drumGeo = new THREE.CylinderGeometry(0.7, 0.7, 1.6, 12); drumGeo.rotateZ(Math.PI / 2); this.myGeos.push(drumGeo);
    this.drum = new THREE.Mesh(drumGeo, mats.std({ color: 0x5a5e64, roughness: 0.45, metalness: 0.8 }));
    this.drum.position.set(TX + 4.6, 3.4, TZ + 1); this.drum.name = 'parasail-winch-drum';
    this.group.add(this.drum);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.44, 0.62, 0.27), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    const geo = mergeGeometries(parts, false)!; parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    return geo;
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25, side: THREE.DoubleSide }), 6);
    this.people.name = 'parasail-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) { this.tmp.setHex(SHIRTS[i]); this.people.setColorAt(i, this.tmp); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
  }

  private buildCanopies() {
    const geo = new THREE.SphereGeometry(2.6, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2); this.myGeos.push(geo);
    this.canopies = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.7, side: THREE.DoubleSide }), 4);
    this.canopies.name = 'parasail-canopies'; this.canopies.frustumCulled = false;
    this.canopies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 4; i++) {
      this.tmp.setHex(CANOPY_COLS[i]); this.canopies.setColorAt(i, this.tmp);
      this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -10, 0), this.quat.identity(), this.scl);
      this.canopies.setMatrixAt(i, this.mat);
    }
    if (this.canopies.instanceColor) this.canopies.instanceColor.needsUpdate = true;
    this.group.add(this.canopies);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: 155.2, y: 4.3, z: HZ, rotY: Math.PI / 2, text: 'PARASAIL', color: 0x26c6d9 });
    props.add(this.group, 'lamp', { x: 153, z: 361, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 158, z: 514, color: 0xffe9b0 });
    props.add(this.group, 'desk', { x: 153, z: 356, rotY: Math.PI, text: 'TICKETS', color: 0x26c6d9 });
    props.add(this.group, 'stall', { x: 149.5, z: 379, rotY: 0.3, text: 'PARASAIL', color: 0xff6a4a });
    props.add(this.group, 'cones', { x: 153, z: 530, rotY: Math.PI / 2, color: 0xff6a1a });
  }

  private buildRingAndLamp() {
    const ringGeo = new THREE.RingGeometry(RING_R - 0.35, RING_R, 40); ringGeo.rotateX(-Math.PI / 2); this.myGeos.push(ringGeo);
    this.shadowRing = new THREE.Mesh(ringGeo, this.glow);
    this.shadowRing.name = 'parasail-shadow-ring'; this.shadowRing.castShadow = false; this.shadowRing.visible = false;
    this.shadowRing.position.set(this.ringX, 0.07, this.ringZ);
    this.group.add(this.shadowRing);
    const lampGeo = new THREE.SphereGeometry(0.45, 12, 8); this.myGeos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.glow);
    this.lamp.name = 'parasail-tower-lamp'; this.lamp.castShadow = false;
    this.lamp.position.set(TX, TOWER_H + 1.4, TZ);
    this.group.add(this.lamp);
  }

  private updatePeople(t: number) {
    for (let i = 0; i < 6; i++) {
      let x: number, z: number, yaw: number;
      if (i < 2) { x = TX + 3.6 + i * 1.2; z = TZ + 2.6; yaw = Math.PI * 0.75; }
      else if (i < 4) { x = DOOR_RING.x - 2.4; z = DOOR_RING.z - 1.2 + (i - 2) * 2.4 + Math.sin(t * 0.6 + i * 2) * 0.15; yaw = -Math.PI / 2; }
      else { x = HX - 1 + (i - 4) * 1.2; z = 378 + 0.8; yaw = Math.atan2(HX - x, 369 - z); }
      this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x, Math.abs(Math.sin(t * 1.7 + i * 1.3)) * 0.04, z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Ground shadow of the canopy from the real sun: opposite the sun, stretched by 1 / elevation. */
  private computeShadow() {
    const sd = this.game.gfx.sunDir;
    const elev = Math.max(0.18, sd.y);
    const len = Math.hypot(sd.x, sd.z) || 1;
    let ox = -sd.x / len * (this.py / elev);
    let oz = -sd.z / len * (this.py / elev);
    const d = Math.hypot(ox, oz);
    if (d > 48) { ox *= 48 / d; oz *= 48 / d; }
    this.shOx = ox; this.shOz = oz;
    this.sx = this.px + ox; this.sz = this.pz + oz;
    this.shadowIn = Math.hypot(this.sx - this.shadowRing.position.x, this.sz - this.shadowRing.position.z) < RING_R;
  }

  /** Put the ring on the shadow's orbit: shadow circle centre (tower + shadow offset) plus a fixed offset angle. */
  private aimRing() {
    const a = Math.atan2(this.shOz, this.shOx) + 2.4;
    this.ringX = TX + this.shOx + Math.cos(a) * this.loopR;
    this.ringZ = TZ + this.shOz + Math.sin(a) * this.loopR;
  }

  private startFlight() {
    if (!charge(this.game, PAY.petty, 'Parasail Shadow Landing')) {
      this.game.hud.toast('NEED ' + PAY.petty + ' DOLLARS', 'A Shadow Landing costs ' + PAY.petty + ' dollars'); return;
    }
    this.mode = 'fly'; this.modeT = 0; this.clean = 0; this.flightLeft = FLIGHT_TIME;
    this.angle = 0; this.loopR = LOOP_R; this.py = START_H;
    this.px = TX + LOOP_R; this.pz = TZ; this.yaw = -Math.PI / 2;
    this.computeShadow(); this.aimRing();
    this.shadowRing.position.set(this.ringX, 0.07, this.ringZ);
    const p = this.game.player; p.frozen = true; p.velocity.set(0, 0, 0);
    this.shadowRing.visible = true; this.shadowMark.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'parasail-shadow-landing', text: 'Shadow Landing - descend inside the ring' });
    this.game.bus.emit('toast', { big: 'AIRBORNE!', small: 'Chase your shadow - descend only inside the ring' });
  }

  private descend() {
    if (this.mode !== 'fly') return;
    if (this.shadowIn) {
      this.clean++;
      this.py = Math.max(1.5, this.py - DROP);
      this.aimRing();
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.clean >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'Shadow Landing - 6 clean landings' });
        this.endFlight(true, 'SIX CLEAN LANDINGS!', '+' + PAY.job + ' dollars banked');
        return;
      }
      this.game.hud.toast('CLEAN LANDING ' + this.clean + ' OF 6', this.py <= 2 ? 'Touchdown next' : 'Shadow in the ring - descend again');
    } else {
      this.flightLeft = Math.max(1, this.flightLeft - 10);
      this.py = Math.max(10, this.py - 1.5);
      this.game.shake += 0.03;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('SHADOW OUTSIDE!', 'The shadow missed the ring - 10 seconds lost');
    }
  }

  private endFlight(paid: boolean, big: string, small: string) {
    this.mode = 'idle'; this.modeT = 0;
    const p = this.game.player; p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.shadowRing.position.x, 0.1, this.shadowRing.position.z)); p.facing = this.yaw;
    this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -10, 0), this.quat.identity(), this.scl);
    this.canopies.setMatrixAt(3, this.mat); this.canopies.instanceMatrix.needsUpdate = true;
    this.shadowRing.visible = false; this.shadowMark.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'parasail-shadow-landing' });
    this.game.hud.toast(big, small);
  }

  private poseCanopy() {
    const w = this.wind();
    const sag = Math.max(0.45, 0.75 - this.py / 120 + (this.raining() ? 0.1 : 0));
    this.euler.set(Math.sin(this.game.time * 1.1) * 0.05, this.yaw, -w.x * 0.04);
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.px, this.py + 6.5, this.pz); this.scl.set(1, sag, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.canopies.setMatrixAt(3, this.mat);
    this.canopies.instanceMatrix.needsUpdate = true;
  }

  private updateFly(dt: number) {
    const p = this.game.player;
    if (p.vehicle || this.game.dead || p.health <= 0) { this.endFlight(false, 'FLIGHT ABORTED', 'Back on solid ground'); return; }
    this.modeT += dt; this.flightLeft -= dt;
    // Loop around the tower; steer in and out with A / D (phone stick counts too).
    this.loopR = Math.max(28, Math.min(50, this.loopR + this.game.input.axis('KeyA', 'KeyD') * 7 * dt));
    this.angle += (12 / this.loopR) * dt;
    this.px = TX + Math.cos(this.angle) * this.loopR;
    this.pz = TZ + Math.sin(this.angle) * this.loopR;
    this.yaw = -this.angle;
    this.computeShadow();
    // Ring drifts slowly onto the shadow's orbit as the sun moves.
    this.aimRing();
    this.shadowRing.position.set(
      this.shadowRing.position.x + (this.ringX - this.shadowRing.position.x) * Math.min(1, dt * 0.6),
      0.07,
      this.shadowRing.position.z + (this.ringZ - this.shadowRing.position.z) * Math.min(1, dt * 0.6));
    this.shadowMark.set(this.sx, 0.05, this.sz, 2.4);
    this.glow.emissive.setHex(this.shadowIn ? 0x3cdc5a : 0xffc23f);
    this.glow.emissiveIntensity = this.shadowIn ? 1.6 + Math.sin(this.game.time * 8) * 0.5 : 1.0 + Math.sin(this.game.time * 3) * 0.3;
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz)); p.facing = this.yaw;
    this.poseCanopy();
    if (this.py <= 2) { this.endFlight(this.clean >= 6, 'TOUCHDOWN!', this.clean + ' clean landings on the board'); return; }
    if (this.flightLeft <= 0) { this.mode = 'land'; this.modeT = 0; this.setHud('SHADOW DOWN - LANDING'); return; }
    this.setHud((this.shadowIn ? 'SHADOW IN THE RING - DESCEND!' : 'Shadow outside the ring') + '  ' + Math.ceil(this.flightLeft) + ' s  ' + this.clean + '/6');
    const interact = (this.game as any).interact;
    if (interact) interact.offer({ id: 'parasail-descend', x: this.px, y: this.py, z: this.pz, r: 4, priority: 4,
      label: this.shadowIn ? 'DESCEND - shadow in the ring!' : 'DESCEND - shadow outside, costs 10 s', act: () => this.descend() });
  }

  private updateLand(dt: number) {
    const p = this.game.player;
    if (p.vehicle || this.game.dead || p.health <= 0) { this.endFlight(false, 'FLIGHT ABORTED', 'Back on solid ground'); return; }
    this.modeT += dt;
    const t = Math.min(1, this.modeT / 3), e = t * t * (3 - 2 * t);
    this.py = Math.max(0.1, this.py * (1 - e));
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz)); p.facing = this.yaw;
    this.poseCanopy();
    if (t >= 1) this.endFlight(false, 'LANDED!', this.clean + ' clean landings - 6 banks ' + PAY.job + ' dollars');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - 164, dz = cam.z - 444;
    const near = dx * dx + dz * dz < 600 * 600; // skip loops over 600 m
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.drum.rotation.x += dt * (this.mode === 'idle' ? 0.4 : 2.4);
    if (this.mode === 'idle') {
      this.glow.emissive.setHex(0xffc23f);
      this.glow.emissiveIntensity = 1 + Math.sin(this.game.time * 2.4) * 0.35;
      if (Math.min(Math.hypot(cam.x - HX, cam.z - HZ), Math.hypot(cam.x - TX, cam.z - TZ)) < 150) this.updatePeople(this.game.time);
    }
    if (this.mode === 'fly') { this.updateFly(dt); return; }
    if (this.mode === 'land') { this.updateLand(dt); return; }
    this.setHud('');
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    if (Math.hypot(p.x - DOOR_RING.x, p.z - DOOR_RING.z) < 3.2) {
      interact.offer({ id: 'parasail-shadow-landing', x: DOOR_RING.x, y: 1, z: DOOR_RING.z, r: 3, priority: 3,
        label: 'Shadow Landing - ' + PAY.petty + ' dollars, 120 s', act: () => this.startFlight() });
    }
  }
}
