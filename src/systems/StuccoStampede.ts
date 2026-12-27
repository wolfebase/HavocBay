/**
 * S2825 Stucco Stampede - keep the goats in the ring.
 * The fun is: the goats have eyes - stay out of their sight cone and they
 * settle, step in and they scatter, so herding is stealth in reverse.
 * A stampede bursts at the crossing (410, -328) every 5 real minutes for
 * 90 s. Join on the pavement corner, then keep all 6 goats settled inside
 * the ring for 60 s: a goat within 6 m in your facing cone spooks for 10 s.
 * Each settled goat pays PAY.petty, all six settled pays PAY.job on top.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 410, CZ = -328; // crossing / anchor, ground y 0, flat
const RING_X = 422, RING_Z = -338; // ring centre on the pavement corner, 12 m east / 10 m south of the road lines
const RING_R = 7.5, RING_START = 3, REST_R = 2.5; // at rest: 2.5 m ring; small until the player joins, then RING_R
const NEAR = 300;
const DURATION = 90;
const INTERVAL = 300; // 5 real minutes
const HOLD_S = 60;
const SPOOK_DIST = 6;
const SPOOK_HALF = 0.6; // radians of the player's facing cone
const SPOOK_S = 10;
const GOATS = 6;
const PEN_X = 432, PEN_Z = -342, PEN_HW = 4.5, PEN_HD = 3; // idle pen on the pavement, 11 m+ off the road, east of the ring

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

interface Goat { x: number; z: number; yaw: number; spook: number; fx: number; fz: number; tx: number; tz: number; repath: number; dirty: boolean; wait: number; burst: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const out = tint(g.toNonIndexed(), hex);
  out.rotateX(rx); out.rotateY(ry); out.rotateZ(rz); out.translate(x, y, z);
  return out;
}
function addPart(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  parts.push(part(g, hex, x, y, z, rx, ry, rz));
}
function angleTo(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

export class StuccoStampede implements System {
  // Anchor on the pavement-corner ring (422, -338), not the 410, -328 crossing:
  // at rest only the GOATS sign and its 2.5 m ring show there; pen, goats,
  // herder and truck live in liveGroup, shown only while a stampede runs.
  static anchor = { x: RING_X, z: RING_Z, r: 40 };

  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private liveGroup = new THREE.Group(); // ring props + goats, only while a stampede is live
  private ring: InstHandle;
  private goatsMesh: THREE.InstancedMesh;
  private goatGeo: THREE.BufferGeometry | null = null;
  private penGeo: THREE.BufferGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private penMat = mats.std({ vertexColors: true, roughness: 0.85 }); // shared by goats + pen standing parts
  private glowMat = mats.basic({ vertexColors: true }); // trough water only
  private herderX = NaN; private herderZ = NaN; private herderYaw = NaN;
  private goats: Goat[] = [];
  private herder: CharacterModel | null = null;
  private herderAng = 0;
  private truck: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: RING_X, z: RING_Z, color: '#ffb13f', size: 9 };
  private active = false;
  private elapsed = 0;
  private nextIn = 15; // first stampede lands fast so the show spot is alive
  private joined = false;
  private holdT = 0; // seconds with all six goats settled
  private coneAcc = 0; // 10 Hz sight-cone poll
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.joined) { this.joined = false; this.game.hud.toast('STAMPEDE OVER', 'You were down'); } };

  constructor(private game: Game) {
    (game as any).stuccoStampede = this;
    this.group.name = 'stucco-stampede';
    this.liveGroup.name = 'stucco-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: RING_X, y: 0.06, z: RING_Z, scale: REST_R, color: 0xffb13f, owner: this.group });
    this.goatsMesh = this.buildGoats();
    this.liveGroup.add(this.goatsMesh); // goats + pen are live-only: hidden at rest, shown by start()
    this.herd = dress(this.goatsMesh, 'goat', { owner: this.liveGroup, scale: 1.1 });
    this.buildSet();
    this.makeHerder();
    for (let i = 0; i < GOATS; i++) { const g = this.penSlot(i); this.goats.push(g); this.placeGoat(i, g); g.dirty = false; }
    this.goatsMesh.instanceMatrix.needsUpdate = true;
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'stucco', name: 'GOAT HERD', glyph: 'G', bg: '#b36a1e',
        rows: () => [
          { t: this.active ? 'Stampede live' : 'Stucco Stampede', s: this.active ? `Keep 6 goats settled for 60s - ${this.settledCount()} in the ring` : `Next stampede in ${Math.max(0, Math.ceil(this.nextIn))}s`, c: '#ffb13f' },
          { t: 'Call the herd now', s: `${PAY.petty} dollars a goat, ${PAY.job} dollars for all six`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, holdT: Math.round(this.holdT), settled: this.settledCount(), elapsed: Math.round(this.elapsed), nextIn: Math.round(this.nextIn), busy: this.busy() };
  }

  private setLive(v: boolean) { if (this.liveGroup.visible !== v) this.liveGroup.visible = v; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** One InstancedMesh for all six goats: body, head, horns, legs, tail, bell. Forward is +z. */
  private buildGoats(): THREE.InstancedMesh {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.SphereGeometry(0.42, 14, 10).scale(0.85, 0.85, 1.5), 0xe8ddc8, 0, 0.68, 0), // rounded body
      part(new THREE.SphereGeometry(0.22, 12, 10).scale(0.95, 0.95, 1.15), 0x8a7a5e, 0, 0.95, 0.62), // rounded head
      part(new THREE.CylinderGeometry(0.035, 0.05, 0.3, 6), 0xd8d0bc, -0.11, 1.18, 0.58, 0, 0, 0.35), // horn L
      part(new THREE.CylinderGeometry(0.035, 0.05, 0.3, 6), 0xd8d0bc, 0.11, 1.18, 0.58, 0, 0, -0.35), // horn R
      part(new THREE.BoxGeometry(0.09, 0.45, 0.09), 0xe8ddc8, -0.17, 0.22, 0.36), // leg FL
      part(new THREE.BoxGeometry(0.09, 0.45, 0.09), 0xe8ddc8, 0.17, 0.22, 0.36), // leg FR
      part(new THREE.BoxGeometry(0.09, 0.45, 0.09), 0xe8ddc8, -0.17, 0.22, -0.36), // leg BL
      part(new THREE.BoxGeometry(0.09, 0.45, 0.09), 0xe8ddc8, 0.17, 0.22, -0.36), // leg BR
      part(new THREE.BoxGeometry(0.12, 0.18, 0.12), 0xf2f2f2, 0, 0.72, -0.52), // tail
      part(new THREE.BoxGeometry(0.1, 0.12, 0.05), 0xffc93f, 0, 0.68, 0.78), // bell
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.goatGeo = geo;
    const mesh = new THREE.InstancedMesh(geo ?? new THREE.BoxGeometry(0.5, 0.6, 1), this.penMat, GOATS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = false; mesh.frustumCulled = false;
    const goatTints = [new THREE.Color(0xe8ddc8), new THREE.Color(0xb8a888), new THREE.Color(0x8a6f52)];
    for (let i = 0; i < GOATS; i++) { _m.identity(); mesh.setMatrixAt(i, _m); mesh.setColorAt(i, goatTints[i % goatTints.length]); }
    return mesh;
  }

  private penSlot(i: number): Goat {
    const x = PEN_X - PEN_HW + 1 + (i % 3) * 3.4, z = PEN_Z - PEN_HD + 1.4 + Math.floor(i / 3) * 2.8;
    return { x, z, yaw: (i % 3) * 0.9 - 0.5, spook: 0, fx: 0, fz: 1, tx: x, tz: z, repath: 0, dirty: true, wait: i * 0.7, burst: 0 };
  }
  private placeGoat(i: number, g: Goat) {
    _e.set(0, g.yaw, 0); _q.setFromEuler(_e);
    _v.set(g.x, 0, g.z);
    _m.compose(_v, _q, _s);
    this.goatsMesh.setMatrixAt(i, _m);
  }

  /** Live-only goat farm: split-wood fence with gate, stump + plank bridge, stone trough, hay rack. */
  private buildSet() {
    const parts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const rail = (x: number, z: number, len: number, alongX: boolean, y: number, tilt = 0) => {
      const g = alongX ? new THREE.BoxGeometry(len, 0.12, 0.06) : new THREE.BoxGeometry(0.06, 0.12, len);
      addPart(parts, g, 0x8a6238, x, y, z, alongX ? 0 : 0);
      if (tilt) { /* slight sag baked by splitting rails below */ }
    };
    // posts around the pen, gap on the west side = the gate
    for (let i = 0; i <= 6; i++) {
      const x = PEN_X - PEN_HW + (i / 6) * PEN_HW * 2;
      addPart(parts, new THREE.BoxGeometry(0.16, 1.15, 0.16), 0x6b4a2e, x, 0.57, PEN_Z - PEN_HD);
      addPart(parts, new THREE.BoxGeometry(0.16, 1.15, 0.16), 0x6b4a2e, x, 0.57, PEN_Z + PEN_HD);
    }
    for (let i = 0; i <= 4; i++) {
      const z = PEN_Z - PEN_HD + (i / 4) * PEN_HD * 2;
      addPart(parts, new THREE.BoxGeometry(0.16, 1.15, 0.16), 0x6b4a2e, PEN_X + PEN_HW, 0.57, z);
      if (i !== 2) addPart(parts, new THREE.BoxGeometry(0.16, 1.15, 0.16), 0x6b4a2e, PEN_X - PEN_HW, 0.57, z);
    }
    // split-wood rails: two heights, slightly uneven
    for (const y of [0.45, 0.95]) {
      rail(PEN_X, PEN_Z - PEN_HD, PEN_HW * 2, true, y);
      rail(PEN_X, PEN_Z + PEN_HD, PEN_HW * 2, true, y + 0.03);
      rail(PEN_X + PEN_HW, PEN_Z, PEN_HD * 2, false, y);
      if (y < 0.9) { // west rails split around the gate gap
        addPart(parts, new THREE.BoxGeometry(0.06, 0.12, 1.6), 0x8a6238, PEN_X - PEN_HW, y, PEN_Z - 1.9);
        addPart(parts, new THREE.BoxGeometry(0.06, 0.12, 1.6), 0x8a6238, PEN_X - PEN_HW, y, PEN_Z + 1.9);
      }
    }
    // gate leaf, ajar
    addPart(parts, new THREE.BoxGeometry(0.07, 1.0, 1.4), 0x9a7448, PEN_X - PEN_HW - 0.45, 0.55, PEN_Z + 0.55, 0);
    // tree stump + plank bridge over it (goats stand on top in the pen)
    const stump = new THREE.CylinderGeometry(0.42, 0.52, 0.72, 10).toNonIndexed();
    stump.translate(PEN_X - 2.2, 0.36, PEN_Z + 1.2); parts.push(tint(stump, 0x6b4a2e));
    for (let i = 0; i < 4; i++) addPart(parts, new THREE.BoxGeometry(1.7, 0.07, 0.34), 0x9a7448, PEN_X - 2.2, 0.76, PEN_Z + 0.55 + i * 0.38);
    // stone trough (stone in the standing batch, water surface in the glow batch)
    addPart(parts, new THREE.BoxGeometry(1.7, 0.45, 0.7), 0x8a8a84, PEN_X + 3.6, 0.23, PEN_Z + 2.2);
    addPart(glowParts, new THREE.BoxGeometry(1.5, 0.08, 0.5), 0x4fc3e8, PEN_X + 3.6, 0.48, PEN_Z + 2.2);
    // hay rack: posts, rails and a bundle of hay
    addPart(parts, new THREE.BoxGeometry(0.14, 1.3, 0.14), 0x6b4a2e, PEN_X + 3.2, 0.65, PEN_Z - 2.2);
    addPart(parts, new THREE.BoxGeometry(0.14, 1.3, 0.14), 0x6b4a2e, PEN_X + 4.4, 0.65, PEN_Z - 2.2);
    addPart(parts, new THREE.BoxGeometry(1.5, 0.1, 0.5), 0x8a6238, PEN_X + 3.8, 1.25, PEN_Z - 2.2);
    const hay = new THREE.SphereGeometry(0.45, 10, 8).scale(1.6, 0.55, 0.6).toNonIndexed();
    hay.translate(PEN_X + 3.8, 1.12, PEN_Z - 2.2); parts.push(tint(hay, 0xd8b84a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.penGeo = geo;
      const mesh = new THREE.Mesh(geo, this.penMat); // one mesh for fence, stump, bridge, trough, hay rack
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh); // pen fence is live-only
    }
    const glow = mergeGeometries(glowParts, false);
    glowParts.forEach((g) => g.dispose());
    if (glow) {
      this.glowGeo = glow;
      const mesh = new THREE.Mesh(glow, this.glowMat); // one glow mesh: trough water
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    props.add(this.liveGroup, 'lamp', { x: PEN_X + 4.6, z: PEN_Z + 3.6 });
    // At rest only this GOATS sign and the 2.5 m ring show.
    props.add(this.group, 'sign', { x: 425.5, z: RING_Z, rotY: -Math.PI / 2, text: 'GOATS', color: 0xb36a1e });
  }

  private makeHerder() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(RING_X + RING_R + 1.2, 0, RING_Z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.herder = m;
    } catch { this.herder = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.elapsed = 0; this.joined = false; this.holdT = 0; this.coneAcc = 0;
    for (let i = 0; i < this.goats.length; i++) {
      const g = this.goats[i]; // the same pen goats run out through the gate, toward the ring
      g.x = PEN_X - PEN_HW + 0.4 + (i % 3) * 0.9; g.z = PEN_Z - PEN_HD + 0.6 + Math.floor(i / 3) * 1.1;
      g.yaw = Math.atan2(RING_X - g.x, RING_Z - g.z);
      g.spook = 0; g.repath = 0; g.wait = 0; g.burst = 1.4; g.tx = RING_X; g.tz = RING_Z; g.dirty = true;
    }
    this.setLive(true);
    this.ring.setColor(0xffb13f); this.ring.set(RING_X, 0.06, RING_Z, RING_START); this.ring.setVisible(true);
    this.spawnTruck();
    this.game.bus.emit('mission', { kind: 'start', id: 'stucco-stampede', text: 'Stucco Stampede - keep the goats in the ring' });
    this.game.hud.toast('STAMPEDE!', 'Join the ring and keep the goats calm');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(RING_X, 1, RING_Z) }); } catch { /* optional */ }
  }

  stop() { this.end(false); }
  cancel() { this.end(false); }
  abort() { this.end(false); }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      // Kerb bay on street x = 410, 6.5 m east of the centre line, north of the crossing.
      this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(416.5, 0.9, -316), 0, 0x35c46a);
      this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }

  private removeTruck() {
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
  }

  private join() {
    if (!this.active || this.joined || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - RING_X, p.z - RING_Z) > RING_R + 3) return;
    this.joined = true; this.holdT = 0;
    this.ring.set(RING_X, 0.06, RING_Z, RING_R);
    this.game.hud.toast('HERDING', 'Keep all six goats settled for 60 seconds');
  }

  private settledCount(): number {
    let n = 0;
    for (const g of this.goats) if (g.spook <= 0 && Math.hypot(g.x - RING_X, g.z - RING_Z) <= RING_R) n++;
    return n;
  }

  private end(done: boolean) {
    if (!this.active) return;
    this.active = false; this.joined = false; this.holdT = 0;
    this.setLive(false);
    this.ring.set(RING_X, 0.06, RING_Z, REST_R); this.ring.setVisible(true); // back to the rest front
    this.removeTruck();
    this.nextIn = INTERVAL;
    this.setHud('');
    if (done) this.game.bus.emit('mission', { kind: 'pass', id: 'stucco-stampede', text: 'Herd held for 60 seconds' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'stucco-stampede', text: 'Stampede ended' });
  }

  private win() {
    const each = PAY.petty * GOATS;
    this.game.bus.emit('cash', { amount: each, reason: 'six settled goats' });
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'all six goats held in the ring' });
    this.game.hud.toast('HERD BANKED', `+${each} dollars, plus ${PAY.job} dollars for all six`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.end(true);
  }

  private expire() {
    if (this.joined) {
      const settled = this.settledCount();
      if (settled > 0) {
        this.game.bus.emit('cash', { amount: PAY.petty * settled, reason: 'goats settled at the end of the stampede' });
        this.game.hud.toast('STAMPEDE OVER', `${settled} goats settled - +${PAY.petty * settled} dollars`);
      } else this.game.hud.toast('STAMPEDE OVER', 'No goats settled');
    } else this.game.hud.toast('STAMPEDE OVER', 'The goats settled down');
    this.end(false);
  }

  /** 10 Hz: a goat within 6 m inside the player's facing cone spooks for 10 s. */
  private checkCones() {
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    const px = p.position.x, pz = p.position.z;
    for (const g of this.goats) {
      if (g.spook > 0) continue;
      const dx = g.x - px, dz = g.z - pz;
      if (dx * dx + dz * dz > SPOOK_DIST * SPOOK_DIST) continue;
      if (Math.abs(angleTo(p.facing, Math.atan2(dx, dz))) < SPOOK_HALF) {
        g.spook = SPOOK_S;
        const len = Math.hypot(dx, dz) || 1;
        g.fx = dx / len; g.fz = dz / len;
        if (this.joined) this.game.hud.toast('SPOOKED!', 'A goat scattered - back off and wait');
      }
    }
  }

  private stepGoats(d: number) {
    const p = this.game.player.position;
    let anyDirty = false;
    for (let i = 0; i < this.goats.length; i++) {
      const g = this.goats[i];
      const bx = g.x, bz = g.z, by = g.yaw;
      let speed = 0;
      if (g.burst > 0) {
        g.burst -= d;
        const dx = RING_X - g.x, dz = RING_Z - g.z, dist = Math.hypot(dx, dz);
        if (dist > 0.5) { g.x += (dx / dist) * 6 * d; g.z += (dz / dist) * 6 * d; g.yaw += angleTo(g.yaw, Math.atan2(dx, dz)) * Math.min(1, d * 6); }
      } else if (g.spook > 0) {
        g.spook -= d;
        speed = 4.5;
        // Flee away from the player, but steer home if it runs far from the ring.
        const cx = g.x - RING_X, cz = g.z - RING_Z;
        if (cx * cx + cz * cz > 20 * 20) { g.fx = -cx / (Math.hypot(cx, cz) || 1); g.fz = -cz / (Math.hypot(cx, cz) || 1); }
        else if (Math.hypot(g.x - p.x, g.z - p.z) < SPOOK_DIST) {
          const dx = g.x - p.x, dz = g.z - p.z, len = Math.hypot(dx, dz) || 1;
          g.fx = dx / len; g.fz = dz / len;
        }
        g.x += g.fx * speed * d; g.z += g.fz * speed * d;
        g.yaw += angleTo(g.yaw, Math.atan2(g.fx, g.fz)) * Math.min(1, d * 6);
      } else {
        const inside = Math.hypot(g.x - RING_X, g.z - RING_Z) <= RING_R - 1;
        g.repath -= d;
        if (!inside || g.repath <= 0 || Math.hypot(g.tx - g.x, g.tz - g.z) < 0.6) {
          g.repath = 1.5 + Math.random() * 2.5;
          const a = Math.random() * Math.PI * 2, r = Math.random() * (RING_R - 1.5);
          g.tx = RING_X + Math.sin(a) * r; g.tz = RING_Z + Math.cos(a) * r;
        }
        const dx = g.tx - g.x, dz = g.tz - g.z, dist = Math.hypot(dx, dz);
        if (dist > 0.3) {
          speed = 1.2;
          g.x += (dx / dist) * speed * d; g.z += (dz / dist) * speed * d;
          g.yaw += angleTo(g.yaw, Math.atan2(dx, dz)) * Math.min(1, d * 4);
        }
      }
      g.dirty = g.dirty || g.x !== bx || g.z !== bz || g.yaw !== by;
      if (g.dirty) { this.placeGoat(i, g); g.dirty = false; anyDirty = true; }
    }
    if (anyDirty) this.goatsMesh.instanceMatrix.needsUpdate = true;
  }

  private stepHerder(d: number) {
    if (!this.herder) return;
    this.herderAng += d * 0.15;
    const r = RING_R + 1.2;
    const x = RING_X + Math.sin(this.herderAng) * r, z = RING_Z + Math.cos(this.herderAng) * r;
    const yaw = Math.atan2(RING_X - x, RING_Z - z);
    if (x !== this.herderX || z !== this.herderZ || yaw !== this.herderYaw) {
      this.herderX = x; this.herderZ = z; this.herderYaw = yaw;
      this.herder.object.position.set(x, 0, z);
      this.herder.object.rotation.y = yaw;
    }
    try { this.herder.update(d); } catch { /* clip loading */ }
  }

  update(dt: number) {
    if ((this.game.gfx.camera.position.x - RING_X) ** 2 + (this.game.gfx.camera.position.z - RING_Z) ** 2 > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; return; }
    if (this.disposed) return;
    if (!this.group.visible) this.group.visible = true; // only on change; far check above already keeps anything within 60 m visible
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      this.nextIn -= d;
      if (this.nextIn <= 0) { this.start(); return; }
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - PEN_X, p.position.z - PEN_Z) < 7) {
        (this.game as any).interact?.offer({
          id: 'stucco-pen-start', x: PEN_X, y: 1, z: PEN_Z, r: 7, priority: 4,
          label: `Release the herd - ${PAY.petty} dollars each, ${PAY.job} for all six`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.elapsed += d;
    this.game.frameBlips.push(this.blip);
    this.coneAcc += d;
    if (this.coneAcc >= 0.1) { this.coneAcc -= 0.1; this.checkCones(); }
    this.stepGoats(d);
    this.stepHerder(d);
    const p = this.game.player?.position;
    if (this.joined && p && !this.game.dead) {
      if (this.settledCount() === GOATS) this.holdT += d;
      this.setHud(`HERDING - ${Math.floor(this.holdT)} / ${HOLD_S}s settled, ${this.settledCount()} of 6 in the ring`);
      if (this.holdT >= HOLD_S) { this.win(); return; }
    } else if (p && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - RING_X, p.z - RING_Z) < RING_R + 3) {
      (this.game as any).interact?.offer({
        id: 'stucco-stampede-join', x: RING_X, y: 1, z: RING_Z, r: RING_R + 3, priority: 8,
        label: `Herd the goats - ${PAY.petty} dollars each, ${PAY.job} for all six`,
        act: () => this.join(),
      });
      this.setHud(`Stampede live - ${Math.ceil(DURATION - this.elapsed)}s left, join in the ring`);
    } else if (p && Math.hypot(p.x - CX, p.z - CZ) < 30) {
      this.setHud(`Stampede live - ${Math.ceil(DURATION - this.elapsed)}s left`);
    } else this.setHud('');
    if (this.elapsed >= DURATION) this.expire();
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.end(false);
    this.removeTruck();
    if (this.herder) this.liveGroup.remove(this.herder.object);
    this.herder = null;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.goatGeo?.dispose(); this.goatGeo = null;
    this.penGeo?.dispose(); this.penGeo = null;
    this.glowGeo?.dispose(); this.glowGeo = null;
    this.hud?.remove();
    delete (this.game as any).stuccoStampede;
  }
}
