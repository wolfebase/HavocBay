/**
 * S3835 - Neon Strip Kebab Yard, the shuffle rebuild. The yard sits on the open
 * west face of the block centre (287, -41), front toward -x, ground y 0.
 * The queue is the motor: the two spits turn only while the queue shuffles
 * forward, so you serve on the shuffle, not on an order list. One offer for
 * PAY.petty starts a 120-second grill shift; hold 1 s to serve while the queue
 * shuffles (a still-queue serve costs 10 s), 6 serves bank PAY.job, and a
 * 12-dollar platter restores 25 HP. At rest only the cyan KEBAB neon and one
 * 3 m ring show; the queue and the spits are still.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 287, CZ = -41; // block centre anchor
const FRONT_X = 270.8; // coral front face, west of the rink wall
const GRILL_X = 268.9, GRILL_Z = CZ;
const QUEUE_X = 267.2;
const SLOT_Z = [-37.8, -39.3, -40.8, -42.3, -43.8]; // front slot first
const VIA_X = 265.6, VIA_Z = -36.8; // recycler walks round the front, then down the back
const STALL_X = 267, STALL_Z = -35.5;
const NEAR = 300, SHIFT_S = 120, NEED = 6, LOW_COST = 10, PLATTER_COST = 12, PLATTER_HP = 25;
const STILL_S = 1.4, HOLD_S = 1.6;
const CORAL = 0xff6a5a, CORAL_D = 0xd84a3a, CYAN = 0x35e0ff, CYAN_D = 0x1f8a9a,
  SAND = 0xf2dcc0, SAND_D = 0xd8c49a, CHAR = 0x2a2a2c, MEAT = 0xb85a30, STEEL = 0x8c9096;

function tint(hex: number): Float32Array {
  return new Float32Array([((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]);
}

export class RoomKebabYard implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private spitMat = mats.unique({ color: 0xffffff, vertexColors: true, emissive: 0xff8a33, emissiveIntensity: 0.4, roughness: 0.5, metalness: 0.4 });
  private spits: THREE.Group[] = [];
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private angle = 0;
  private running = false;
  private left = 0;
  private serves = 0;
  private phase: 'still' | 'anim' | 'shuffle' = 'still';
  private phaseT = STILL_S;
  private px: number[] = []; private pz: number[] = [];
  private tx: number[] = []; private tz: number[] = [];
  private recycleStage = 0; // 0 = to via point, 1 = to back slot
  private folkHidden = true;
  private car: Vehicle | null = null;
  private wallCol: RAPIER.Collider | null = null;
  private disposed = false;
  private blip = { x: CX, z: CZ, color: '#ff6a5a', size: 8 };

  constructor(private game: Game) {
    (game as any).kebab = this;
    this.group.name = 'kebab-yard';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    for (let i = 0; i < SLOT_Z.length; i++) { this.px.push(QUEUE_X); this.pz.push(SLOT_Z[i]); this.tx.push(QUEUE_X); this.tz.push(SLOT_Z[i]); }
    this.folk = crowd('casual', SLOT_Z.length, { owner: this.group });
    this.build();
    this.ring = inst.add('ring', { x: GRILL_X, y: 0.05, z: GRILL_Z, scale: 3, color: 0xff6a5a, owner: this.group });
    this.spawnCar();
    this.wallCol = this.game.world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.25, 1.8, 6).setTranslation(FRONT_X, 1.8, CZ),
    );
  }

  private part(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    const c = tint(hex), n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c[0]; arr[i * 3 + 1] = c[1]; arr[i * 3 + 2] = c[2]; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    g.translate(x, y, z);
    parts.push(g);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // coral front, facing -x: stucco wall, coral cornice, cyan base and returns
    this.part(parts, SAND, FRONT_X, 1.8, CZ, 0.4, 3.6, 12);
    this.part(parts, CORAL, FRONT_X - 0.05, 3.55, CZ, 0.5, 0.35, 12.4);
    this.part(parts, CYAN, FRONT_X - 0.05, 0.25, CZ, 0.5, 0.5, 12);
    this.part(parts, CYAN_D, FRONT_X - 1.5, 1.8, CZ - 6.2, 3, 3.6, 0.4);
    this.part(parts, CYAN_D, FRONT_X - 1.5, 1.8, CZ + 6.2, 3, 3.6, 0.4);
    this.part(parts, SAND_D, FRONT_X - 1.5, 3.72, CZ, 3.2, 0.2, 12.6);
    this.part(parts, CORAL_D, FRONT_X - 1.5, 3.88, CZ, 3.4, 0.18, 12.9);
    // sand apron and grill counter along z, two coral spit frames
    this.part(parts, SAND_D, GRILL_X - 0.6, 0.03, GRILL_Z, 3.4, 0.06, 7);
    this.part(parts, CHAR, GRILL_X, 0.53, GRILL_Z, 1.1, 1.05, 5);
    this.part(parts, CYAN, GRILL_X, 1.09, GRILL_Z, 1.3, 0.08, 5.2);
    for (const z of [GRILL_Z - 1.2, GRILL_Z + 1.2]) {
      this.part(parts, CORAL, GRILL_X - 0.55, 1.1, z, 0.18, 2.2, 0.18);
      this.part(parts, CORAL, GRILL_X + 0.55, 1.1, z, 0.18, 2.2, 0.18);
      this.part(parts, CORAL, GRILL_X, 2.2, z, 1.1, 0.18, 0.18);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
    // two turning spits on the one unique emissive material, rods along x
    for (const z of [GRILL_Z - 1.2, GRILL_Z + 1.2]) {
      const spit = new THREE.Group();
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.9, 8).rotateZ(Math.PI / 2), this.spitMat);
      rod.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(rod.geometry.attributes.position.count * 3).fill(0.55), 3));
      spit.add(rod);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const chunk = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.18), this.spitMat);
        const c = tint(MEAT), n = chunk.geometry.attributes.position.count;
        const arr = new Float32Array(n * 3);
        for (let k = 0; k < n; k++) { arr[k * 3] = c[0]; arr[k * 3 + 1] = c[1]; arr[k * 3 + 2] = c[2]; }
        chunk.geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3));
        chunk.position.set(0, Math.cos(a) * 0.25, Math.sin(a) * 0.25);
        spit.add(chunk);
      }
      spit.position.set(GRILL_X, 1.65, z);
      this.group.add(spit);
      this.spits.push(spit);
    }
    // PropKit dressing: exactly six props, allowed kinds only
    props.add(this.group, 'neon', { x: FRONT_X - 0.1, y: 4.25, z: CZ, rotY: -Math.PI / 2, text: 'KEBAB', color: CYAN });
    props.add(this.group, 'floodlight', { x: 266.5, z: -47.5, rotY: -Math.PI / 2, color: 0xffe9b0 });
    props.add(this.group, 'lamp', { x: 268.5, z: -34.5, color: 0xffd98a });
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'PLATTER', color: CORAL });
    props.add(this.group, 'barrier', { x: 266, z: -47, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: 264.5, z: -45.5, rotY: Math.PI / 2, color: 0xff8c1a });
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(264.5, 0.9, -49.5), Math.PI / 2, CYAN);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* kerb car is dressing only */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private get shuffling(): boolean { return this.phase === 'anim' || this.phase === 'shuffle'; }

  private startShuffle() {
    this.phase = 'anim';
    this.recycleStage = 0;
    this.tx[0] = VIA_X; this.tz[0] = VIA_Z;
    for (let i = 1; i < SLOT_Z.length; i++) { this.tx[i] = QUEUE_X; this.tz[i] = SLOT_Z[i - 1]; }
  }

  private stepQueue(d: number) {
    this.phaseT -= d;
    if (this.phase === 'still' && this.phaseT <= 0) this.startShuffle();
    else if (this.phase === 'shuffle' && this.phaseT <= 0) { this.phase = 'still'; this.phaseT = STILL_S; }
    else if (this.phase === 'anim') {
      let settled = true;
      for (let i = 0; i < SLOT_Z.length; i++) {
        const dx = this.tx[i] - this.px[i], dz = this.tz[i] - this.pz[i];
        const dist = Math.hypot(dx, dz);
        if (dist > 0.05) {
          settled = false;
          const step = Math.min(dist, 2.4 * d);
          this.px[i] += (dx / dist) * step; this.pz[i] += (dz / dist) * step;
        }
        if (i === 0 && this.recycleStage === 0 && dist <= 0.05) {
          this.recycleStage = 1; this.tx[0] = QUEUE_X; this.tz[0] = SLOT_Z[SLOT_Z.length - 1];
          settled = false;
        }
      }
      if (settled) { this.phase = 'shuffle'; this.phaseT = HOLD_S; }
    }
    for (let i = 0; i < SLOT_Z.length; i++) this.folk.setAt(i, this.px[i], 0, this.pz[i], Math.PI / 2);
  }

  private startShift() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'kebab grill shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a grill shift`);
      return;
    }
    this.running = true;
    this.left = SHIFT_S;
    this.serves = 0;
    this.phase = 'still'; this.phaseT = STILL_S;
    for (let i = 0; i < SLOT_Z.length; i++) { this.px[i] = QUEUE_X; this.pz[i] = SLOT_Z[i]; this.tx[i] = QUEUE_X; this.tz[i] = SLOT_Z[i]; }
    this.folkHidden = false;
    for (let i = 0; i < SLOT_Z.length; i++) this.folk.setVisible(i, true);
    this.game.bus.emit('toast', { big: 'GRILL SHIFT', small: `Serve ${NEED} on the shuffle - ${SHIFT_S} s` });
  }

  private serve() {
    if (!this.running) return;
    if (this.shuffling) {
      this.serves++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(GRILL_X, 1.5, GRILL_Z) });
      if (this.serves >= NEED) {
        this.running = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kebab grill shift' });
        this.game.bus.emit('toast', { big: 'SHIFT BANKED', small: `${NEED} shuffle serves - +${PAY.job} dollars` });
      } else {
        this.game.bus.emit('toast', { big: 'SHUFFLE SERVE', small: `${this.serves}/${NEED} - keep it moving` });
      }
    } else {
      this.left -= LOW_COST;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(GRILL_X, 1.5, GRILL_Z) });
      this.game.bus.emit('toast', { big: 'STILL QUEUE', small: `-${LOW_COST} s - wait for the shuffle` });
      if (this.left <= 0) this.endShift();
    }
  }

  private endShift() {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No payout - serve on the shuffle' });
  }

  private buyPlatter() {
    if (!charge(this.game, PLATTER_COST, 'kebab platter')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PLATTER_COST} dollars for a platter`);
      return;
    }
    this.game.player.health = Math.min(100, this.game.player.health + PLATTER_HP);
    this.game.bus.emit('toast', { big: 'PLATTER', small: `-${PLATTER_COST} dollars - +${PLATTER_HP} HP` });
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, serves: this.serves, left: Math.ceil(this.left), shuffling: this.shuffling, phase: this.phase };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (this.running) {
      this.left -= d;
      if (this.left <= 0 || (p.x - GRILL_X) ** 2 + (p.z - GRILL_Z) ** 2 > 2500) this.endShift();
      if (this.running) {
        this.stepQueue(d);
        if (this.shuffling) this.angle += d * 4.2;
        const glow = this.shuffling ? 2.2 : 0.35 + this.game.gfx.night * 0.5;
        if (Math.abs(this.spitMat.emissiveIntensity - glow) > 0.05) this.spitMat.emissiveIntensity = glow;
        for (const s of this.spits) s.rotation.x = this.angle;
        const atGrill = (p.x - GRILL_X) ** 2 + (p.z - GRILL_Z) ** 2 < 36;
        if (atGrill && !this.game.player.vehicle && !this.game.dead) {
          (this.game as any).interact?.offer({
            id: 'kebab-shuffle-serve', x: GRILL_X, y: 1.2, z: GRILL_Z, r: 4, priority: 3, hold: 1,
            label: this.shuffling ? 'Serve - SHUFFLE!' : `Serve (queue still -${LOW_COST} s)`,
            act: () => this.serve(),
          });
          this.setHud(`KEBAB ${this.serves}/${NEED} - ${Math.ceil(this.left)}s - ${this.shuffling ? 'SHUFFLE!' : 'wait for shuffle'}`);
        } else this.setHud(`KEBAB ${this.serves}/${NEED} - ${Math.ceil(this.left)}s`);
      } else this.setHud('');
    } else {
      if (!this.folkHidden) {
        for (let i = 0; i < SLOT_Z.length; i++) this.folk.setVisible(i, false);
        this.folkHidden = true;
      }
      if (Math.abs(this.spitMat.emissiveIntensity - 0.35) > 0.05) this.spitMat.emissiveIntensity = 0.35;
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead) {
        if ((p.x - GRILL_X) ** 2 + (p.z - GRILL_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'kebab-grill-shift', x: GRILL_X, y: 1.2, z: GRILL_Z, r: 4, priority: 3,
            label: `Work the grill - ${PAY.petty} dollars, ${NEED} shuffle serves pay ${PAY.job}`,
            act: () => this.startShift(),
          });
        }
        if ((p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'kebab-platter', x: STALL_X, y: 1.2, z: STALL_Z, r: 3, priority: 2,
            label: `Platter - ${PLATTER_COST} dollars, +${PLATTER_HP} HP`,
            act: () => this.buyPlatter(),
          });
        }
      }
    }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.folk?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.spitMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    if (this.wallCol) { this.game.world.removeCollider(this.wallCol, false); this.wallCol = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    delete (this.game as any).kebab;
  }
}
