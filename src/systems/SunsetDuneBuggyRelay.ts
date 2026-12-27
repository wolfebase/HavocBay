/**
 * S4293 - Sunset Dune Buggy Relay, the ridge rebuild.
 * At 480, 560 on the Sunset Shore sand (ground y -0.2): a coral dune
 * front facing west, a turquoise RELAY neon, one small ring (<= 3 m)
 * and a real parked buggy on the sand road. The dune ridge between
 * the buggy and the handover dock slides, then settles, on a 14 s
 * cycle. One offer starts a 150-second relay for PAY.petty: tap to
 * hand over only while the ridge is sliding - a still-ridge handover
 * costs 10 s. Six clean handovers bank PAY.job. The front lamp
 * pulses on one unique emissive material. Show spot: 465,2,560
 * looking at 19,480,0,560.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 480, CZ = 560, GY = -0.2;
const NEAR = 300;
const RELAY_LEN = 150;
const NEED = 6;
const SLIDE_T = 4, SETTLE_T = 3, CYCLE = SLIDE_T * 2 + SETTLE_T * 2;
const SLIDE_X = 2.2;
const DOCK_X = CX - 3.5;
const CAR_KIND = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';
const CORAL = 0xff7a5c, TEAL = 0x2fd8ff, SAND = 0xe9cf9a, CREAM = 0xf2e3c6, DARK = 0x2b3a4a;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetDuneBuggyRelay implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private staticGeo: THREE.BufferGeometry | null = null;
  private ridgeGeo: THREE.BufferGeometry | null = null;
  private ridge: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x2fd8ff, emissive: 0x2fd8ff, emissiveIntensity: 1.4 });
  private lampGeo = new THREE.BoxGeometry(0.14, 0.5, 0.5);
  private lampMesh: THREE.Mesh;
  private buggy: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastHudKey = '';
  private lastSliding: boolean | null = null;
  private lastRidgeX = NaN;
  private cycleT = 0;
  private sliding = false;
  private blip: Blip = { x: DOCK_X, z: CZ, color: '#2fd8ff', size: 9 };
  private live = false;
  private left = 0;
  private handovers = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetDuneBuggyRelay = this;
    this.group.name = 'sunset-dune-buggy-relay';
    this.liveGroup.name = 'sunset-dune-buggy-relay-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.ring = inst.add('ring', { x: DOCK_X, y: GY + 0.06, z: CZ, scale: 3, color: TEAL, owner: this.group });
    // Rest state: RELAY neon, the dune front, the sliding ridge and the parked buggy.
    props.add(this.group, 'neon', { x: CX - 0.35, y: GY + 4.0, z: CZ, rotY: -Math.PI / 2, text: 'RELAY', color: TEAL });
    this.buildFront();
    this.buildRidge();
    this.buildLiveProps();
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.position.set(CX - 0.28, GY + 3.85, CZ - 6);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    game.gfx.scene.add(this.group);
    this.spawnBuggy();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: relay still works */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rz = 0) => {
      const t = g.toNonIndexed();
      if (rz) t.rotateZ(rz);
      t.translate(x, y, z);
      parts.push(tint(t, hex));
    };
    // Coral dune front facing west (-x), 24 m along z.
    add(new THREE.BoxGeometry(0.18, 3.4, 24), CX, GY + 1.7, CZ, CORAL);
    add(new THREE.BoxGeometry(0.3, 0.28, 24.4), CX, GY + 3.5, CZ, TEAL);
    add(new THREE.BoxGeometry(0.55, 0.35, 24.4), CX, GY + 0.18, CZ, 0x8a3b2a);
    for (let i = 0; i < 4; i++) {
      const z = CZ - 9 + i * 6;
      add(new THREE.BoxGeometry(0.06, 2.2, 3.6), CX - 0.12, GY + 1.55, z, CREAM);
      add(new THREE.BoxGeometry(0.3, 3.4, 0.45), CX, GY + 1.7, z + 3, TEAL);
    }
    // Handover board on the west face.
    add(new THREE.BoxGeometry(0.1, 1.7, 1.6), CX - 0.14, GY + 1.0, CZ + 5.5, DARK);
    for (let i = 0; i < 3; i++) add(new THREE.BoxGeometry(0.12, 0.22, 1.5), CX - 0.16, GY + 1.5 - i * 0.45, CZ + 5.5, i % 2 ? TEAL : CORAL);
    // Sand road strip under the parked buggy.
    add(new THREE.BoxGeometry(9, 0.06, 5.5), CX - 10, GY + 0.03, CZ, SAND);
    // Handover dock platform west of the front.
    add(new THREE.BoxGeometry(4.2, 0.16, 7), DOCK_X, GY + 0.08, CZ, 0xd9b078);
    add(new THREE.BoxGeometry(4.4, 0.12, 0.3), DOCK_X, GY + 0.18, CZ - 3.5, TEAL);
    add(new THREE.BoxGeometry(4.4, 0.12, 0.3), DOCK_X, GY + 0.18, CZ + 3.5, TEAL);
    // Ridge rail along the dock's west edge.
    for (let i = 0; i < 5; i++) {
      add(new THREE.BoxGeometry(0.16, 1.1, 0.16), CX - 5.4, GY + 0.55, CZ - 3 + i * 1.5, DARK);
    }
    add(new THREE.BoxGeometry(0.12, 0.12, 7), CX - 5.4, GY + 1.05, CZ, CORAL);
    add(new THREE.BoxGeometry(0.12, 0.12, 7), CX - 5.4, GY + 0.65, CZ, TEAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.staticGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildRidge() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rz = 0) => {
      const t = g.toNonIndexed();
      if (rz) t.rotateZ(rz);
      t.translate(x, y, z);
      parts.push(tint(t, hex));
    };
    // One sliding crest: sand base, coral crest, turquoise lip, side mounds.
    add(new THREE.BoxGeometry(3.4, 0.7, 19), 0, 0.35, 0, SAND);
    add(new THREE.BoxGeometry(2.6, 1.2, 19), -0.1, 1.1, 0, CORAL, 0.3);
    add(new THREE.BoxGeometry(2.68, 0.18, 19.1), 0.35, 1.72, 0, TEAL, 0.3);
    add(new THREE.BoxGeometry(2.2, 0.9, 4), -1.5, 0.45, -7.5, 0xe0bd7e, -0.2);
    add(new THREE.BoxGeometry(2.2, 0.9, 4), 1.5, 0.45, 7.5, 0xe0bd7e, 0.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.ridgeGeo = geo;
    this.ridge = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.ridge.position.set(CX - 6, GY, CZ);
    this.ridge.castShadow = false; this.ridge.receiveShadow = true;
    this.ridge.userData.hero = true;
    this.group.add(this.ridge);
  }

  private buildLiveProps() {
    props.add(this.liveGroup, 'lamp', { x: CX - 6, y: GY, z: CZ - 6, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX - 6, y: GY, z: CZ + 6, rotY: Math.PI / 2, color: TEAL });
    props.add(this.liveGroup, 'cones', { x: CX - 11, y: GY, z: CZ, rotY: 0, color: 0xff8a3d });
    props.add(this.liveGroup, 'crates', { x: CX - 6, y: GY, z: CZ + 7, rotY: 0.3, color: CORAL });
    props.add(this.liveGroup, 'barrier', { x: CX - 1, y: GY, z: CZ - 6, rotY: Math.PI / 2, color: TEAL });
  }

  start() { if (!this.live && !this.disposed) this.beginRelay(); }
  stop() { if (this.live) this.endRelay(false); }
  busy() { return this.live; }

  private tryStart() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sunset dune buggy relay')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the relay`);
      return;
    }
    this.beginRelay();
  }

  private beginRelay() {
    this.live = true;
    this.left = RELAY_LEN;
    this.handovers = 0;
    this.lastHudKey = '';
    this.lastSliding = null;
    this.liveGroup.visible = true;
    this.spawnBuggy();
    this.game.hud.toast('DUNE RELAY', `Hand over only while the ridge slides - ${NEED} clean handovers pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5 });
  }

  private spawnBuggy() {
    this.removeBuggy();
    try {
      this.buggy = this.game.spawnVehicle(CAR_KIND, new THREE.Vector3(CX - 12, GY + 0.9, CZ), Math.PI / 2, CORAL);
      this.buggy.input.handbrake = true;
    } catch { this.buggy = null; }
  }

  private removeBuggy() {
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* gone */ }
    }
    this.buggy = null;
  }

  private handOver() {
    if (!this.live || this.disposed) return;
    if (!this.sliding) {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('RIDGE STILL', 'The ridge has settled - 10 seconds off the relay');
      if (this.left <= 0) this.endRelay(false);
      return;
    }
    this.handovers++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    if (this.handovers >= NEED) { this.endRelay(true); return; }
    this.game.hud.toast(`HANDOVER ${this.handovers}/${NEED}`, 'Clean slide - wait for the next slide');
  }

  private endRelay(banked: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.ring.setColor(TEAL);
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset dune buggy relay' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-dune-buggy-relay' });
      this.game.hud.toast('RELAY BANKED', `${NEED} clean slide handovers - +${PAY.job} dollars`);
    } else if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-dune-buggy-relay' });
      this.game.hud.toast('RELAY OVER', `Only ${this.handovers}/${NEED} slide handovers - no pay`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The ridge slides east, settles, slides west, settles - always, even at rest.
    this.cycleT += Math.min(dt, 0.05);
    const t = this.cycleT % CYCLE;
    let off: number;
    if (t < SLIDE_T) {
      const k = t / SLIDE_T; off = -SLIDE_X + (k * k * (3 - 2 * k)) * SLIDE_X * 2;
      this.sliding = true;
    } else if (t < SLIDE_T + SETTLE_T) {
      off = SLIDE_X; this.sliding = false;
    } else if (t < SLIDE_T * 2 + SETTLE_T) {
      const k = (t - SLIDE_T - SETTLE_T) / SLIDE_T; off = SLIDE_X - (k * k * (3 - 2 * k)) * SLIDE_X * 2;
      this.sliding = true;
    } else {
      off = -SLIDE_X; this.sliding = false;
    }
    if (this.ridge && off !== this.lastRidgeX) {
      this.ridge.position.x = CX - 6 + off;
      this.lastRidgeX = off;
    }
    if (this.sliding !== this.lastSliding) {
      this.lastSliding = this.sliding;
      this.ring.setColor(this.sliding ? TEAL : CORAL);
    }
    // Front lamp pulses on its one unique emissive material.
    this.lampMat.emissive.setHex(this.sliding ? TEAL : CORAL);
    this.lampMat.color.setHex(this.sliding ? TEAL : CORAL);
    this.lampMat.emissiveIntensity = this.sliding ? 1.4 + Math.sin(this.game.time * 9) * 0.8 : 0.4 + Math.sin(this.game.time * 3) * 0.15;
    const p = this.game.player.position;
    const near = (p.x - DOCK_X) ** 2 + (p.z - CZ) ** 2 < 42.25;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;
    if (!this.live) {
      this.setHud('');
      if (onFoot && near && inter && typeof inter.offer === 'function') {
        inter.offer({ id: 'sunset-dune-buggy-relay-start', x: DOCK_X, y: GY + 1, z: CZ, r: 6.5, priority: 4, label: `Start the relay - ${PAY.petty} dollars`, act: () => this.tryStart() });
      }
      return;
    }
    this.left -= Math.min(dt, 0.05);
    if (this.left <= 0) { this.endRelay(false); return; }
    this.game.frameBlips.push(this.blip);
    if (onFoot && near && inter && typeof inter.offer === 'function') {
      inter.offer({
        id: 'sunset-dune-buggy-relay-handover', x: DOCK_X, y: GY + 1, z: CZ, r: 6.5, priority: 6,
        label: this.sliding ? `Hand over on the slide ${this.handovers + 1}/${NEED}` : `Hand over - ridge is settled ${this.handovers}/${NEED}`,
        act: () => this.handOver(),
      });
    }
    const sec = Math.ceil(this.left);
    const key = `${sec}|${this.sliding ? 1 : 0}|${this.handovers}`;
    if (key !== this.lastHudKey) {
      this.lastHudKey = key;
      this.setHud(`${this.sliding ? 'RIDGE SLIDING' : 'RIDGE SETTLED'} - hand over ${this.handovers}/${NEED} - ${sec}s left`);
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, busy: this.live, handovers: this.handovers, sliding: this.sliding, buggy: !!this.buggy, left: this.live ? Math.ceil(this.left) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeBuggy();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.staticGeo?.dispose();
    this.ridgeGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).sunsetDuneBuggyRelay;
  }
}
