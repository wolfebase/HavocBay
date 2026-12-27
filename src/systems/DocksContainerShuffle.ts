import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -424, CZ = -344;
const NEAR = 300;
const DURATION = 150;
const NEED = 6;
const CYCLE = 4.5;      // upright, then lean, then upright again
const UPRIGHT_END = 1.5;
const RISE_END = 2.3;
const LEAN_END = 3.9;
const _c = new THREE.Color();
const _q = new THREE.Quaternion();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class DocksContainerShuffle implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();   // at rest: SHUFFLE neon + rust container front + one ring
  private live = new THREE.Group();    // leaning stack, rail, lamp, props, truck - only while a shuffle runs
  private rig = new THREE.Group();     // pivots at the stack base: rotation.z leans the stack west, toward the bay
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0x35e0ff, emissiveIntensity: 2 });
  private crates: THREE.Mesh[] = [];
  private crateGeo = new THREE.BoxGeometry(1.7, 1.6, 1.7);
  private crateRust = mats.std({ color: 0xd85a2a, roughness: 0.6, metalness: 0.35 });
  private crateTeal = mats.std({ color: 0x1f8a82, roughness: 0.6, metalness: 0.35 });
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private leaning = false;
  private lean = 0;
  private drops = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  constructor(private game: Game) {
    (game as any).docksContainerShuffle = this;
    this.group.name = 'docks-container-shuffle';
    this.live.name = 'docks-container-shuffle-live';
    this.rig.name = 'docks-container-shuffle-rig';
    this.group.userData.noBatch = true;
    this.live.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.live);
    this.buildFront();
    this.buildLive();
    this.ring = inst.add('ring', { x: CX + 3, y: 0.05, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.live.visible = false;
  }

  /** The rust container front that faces the street, plus the teal SHUFFLE neon. Always visible. */
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    // Container body, east face at local x 0 (world CX): corrugated rust, teal trim, sodium door frame.
    addBox(parts, 0x8a3d22, -1.6, 1.45, 0, 3.2, 2.9, 6.4);                       // body
    for (let i = 0; i < 6; i++) addBox(parts, 0x9e4a28, -0.05, 1.45, -2.55 + i * 1.02, 0.14, 2.7, 0.28); // east ribs
    addBox(parts, 0x1f8a82, -1.6, 3.02, 0, 3.4, 0.22, 6.6);                     // teal roof trim
    addBox(parts, 0x1f8a82, -1.6, 0.12, 0, 3.4, 0.24, 6.6);                     // teal foot
    addBox(parts, 0xd8a02a, -0.08, 1.45, 1.55, 0.12, 2.5, 0.3);                // sodium door posts
    addBox(parts, 0xd8a02a, -0.08, 1.45, -1.55, 0.12, 2.5, 0.3);
    addBox(parts, 0xd8a02a, -0.08, 2.82, 0, 0.12, 0.28, 3.4);                  // door header
    addBox(parts, 0x6e3520, -0.08, 1.45, 0, 0.12, 2.5, 2.8);                   // dark door inset
    addBox(parts, 0x5a4632, -3.4, 0.45, -2.6, 0.7, 0.9, 0.7);                  // west feet
    addBox(parts, 0x5a4632, -3.4, 0.45, 2.6, 0.7, 0.9, 0.7);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.position.set(CX, 0, CZ);
    this.group.add(mesh);
    props.add(this.group, 'neon', { x: CX + 0.15, y: 4.1, z: CZ, rotY: Math.PI / 2, text: 'SHUFFLE', color: 0x35e0ff });
  }

  /** One lean rail on a merged mesh, the crate stack that leans on it, and the front lamp. */
  private buildLive() {
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x7a7d82, 0, 0.18, -1.6, 3.4, 0.36, 0.4);                  // foot rails
    addBox(parts, 0x7a7d82, 0, 0.18, 1.6, 3.4, 0.36, 0.4);
    addBox(parts, 0x3a3d42, -1.7, 0.6, -1.6, 0.3, 1.2, 0.3);                  // rail feet
    addBox(parts, 0x3a3d42, -1.7, 0.6, 1.6, 0.3, 1.2, 0.3);
    addBox(parts, 0xd8a02a, 0.4, 4.9, -1.6, 0.32, 10.6, 0.32, 0);            // lean rail (diagonal, in the x-y plane)
    addBox(parts, 0xd8a02a, 0.4, 4.9, 1.6, 0.32, 10.6, 0.32, 0);
    addBox(parts, 0x8a3d22, -0.9, 1.1, -1.6, 1.6, 0.3, 0.32);                 // rail cross braces
    addBox(parts, 0x8a3d22, 0.9, 4.1, -1.6, 1.6, 0.3, 0.32);
    addBox(parts, 0x8a3d22, -0.9, 1.1, 1.6, 1.6, 0.3, 0.32);
    addBox(parts, 0x8a3d22, 0.9, 4.1, 1.6, 1.6, 0.3, 0.32);
    addBox(parts, 0x1f8a82, 0.4, 5.6, 0, 2.2, 0.3, 3.6);                     // top cap, teal
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      // Lay the diagonal rails into the x-y plane: rotate the whole merged mesh about z by 20 deg
      // so the rail visibly slopes toward the bay instead of standing straight up.
      mesh.rotation.z = 0.35;
      mesh.matrixAutoUpdate = true;
      this.rig.add(mesh);
    }
    // The stack: one crate showing at rest of a run, each clean lean drop reveals the next.
    this.myGeos.push(this.crateGeo);
    for (let i = 0; i < NEED + 1; i++) {
      const m = new THREE.Mesh(this.crateGeo, i % 2 ? this.crateTeal : this.crateRust);
      m.position.set(-0.12 * i, 0.8 + i * 1.62, (i % 2 ? 0.22 : -0.22));
      m.rotation.y = (i % 2 ? 0.06 : -0.06) * i;
      m.castShadow = false; m.receiveShadow = true;
      m.visible = i === 0;
      this.crates.push(m);
      this.rig.add(m);
    }
    const lampGeo = new THREE.BoxGeometry(0.7, 0.45, 0.7);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(0.4, 5.9, 0);
    lamp.castShadow = false;
    this.rig.add(lamp);
    this.rig.position.set(CX + 3, 0, CZ);
    this.live.add(this.rig);
    // Dressing, only while a shuffle runs (6 PropKit props in total, neon included).
    props.add(this.live, 'lamp', { x: CX + 6, z: CZ - 5 });
    props.add(this.live, 'floodlight', { x: CX + 2, z: CZ - 6, rotY: Math.PI });
      props.add(this.live, 'crates', { x: CX + 2, z: CZ + 5, rotY: 0.3 });
      props.add(this.live, 'barrier', { x: CX + 2, z: CZ + 6, rotY: -0.15 });
      props.add(this.live, 'cones', { x: CX + 2, z: CZ - 4, rotY: Math.PI / 2 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'docks container shuffle')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to run the shuffle`);
      return;
    }
    this.active = true;
    this.drops = 0;
    this.elapsed = 0;
    this.lean = 0;
    this.leaning = false;
    this.timeLeft = DURATION;
    for (let i = 0; i < this.crates.length; i++) this.crates[i].visible = i === 0;
    this.rig.rotation.z = 0;
    this.live.visible = true;
    try {
      const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 3, 0.9, CZ + 11), Math.PI / 2, 0xb8522a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-container-shuffle', text: 'Drop crates only while the stack leans toward the bay' });
    this.game.hud.toast('LEAN DROP', `Drop only on the lean - ${DURATION} seconds`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.leaning = false;
    this.live.visible = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private drop() {
    if (!this.active) return;
    if (this.leaning) {
      this.drops++;
      const idx = this.drops; // crates[0] is the base; each clean drop reveals the next crate
      if (idx < this.crates.length) this.crates[idx].visible = true;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: this.game.player.position });
      if (this.drops >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lean drop shuffle' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-container-shuffle' });
        this.game.hud.toast('SHUFFLE BANKED', `+${PAY.job} dollars`);
        this.stop();
      } else {
        this.game.hud.toast(`LEAN DROP ${this.drops}/${NEED}`, 'Caught the lean - wait for the next one');
      }
    } else {
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('UPRIGHT DROP', '10 seconds lost - wait for the lean');
      if (this.timeLeft <= 0) this.fail();
    }
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'docks-container-shuffle' });
    try { this.game.wanted.addHeat(10); } catch { /* wanted offline */ }
    this.game.hud.toast('STACK SETTLED', `+10 heat - ${this.drops} of ${NEED} lean drops`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const inReach = !!p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
    if (!this.active) {
      if (inReach) {
        (this.game as any).interact?.offer({
          id: 'docks-shuffle-start', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: `Start the lean drop - ${PAY.petty} dollars in, ${PAY.job} dollars out`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail(); return; }
    this.game.frameBlips.push(this.blip);
    if (inReach) {
      (this.game as any).interact?.offer({
        id: 'docks-shuffle-drop', x: CX, y: 1, z: CZ, r: 12, priority: 5,
        label: this.leaning ? `DROP the crate - ${this.drops}/${NEED} (LEANING!)` : `Drop the crate - ${this.drops}/${NEED} (upright - wait)`,
        act: () => this.drop(),
      });
    }
    // The lean: upright, rise toward the bay, hold, fall back. Only the lean pays.
    const ph = this.elapsed % CYCLE;
    const maxLean = 0.13 + this.drops * 0.008;
    if (ph < UPRIGHT_END) this.lean = 0;
    else if (ph < RISE_END) this.lean = maxLean * (1 - Math.cos(((ph - UPRIGHT_END) / (RISE_END - UPRIGHT_END)) * Math.PI / 2));
    else if (ph < LEAN_END) this.lean = maxLean;
    else this.lean = maxLean * (1 - (ph - LEAN_END) / (CYCLE - LEAN_END));
    this.leaning = this.lean > 0.05;
    this.rig.rotation.z = this.lean;
    if (this.leaning) {
      this.lampMat.emissive.setHex(0x35e0ff);
      this.lampMat.emissiveIntensity = 2.2 + Math.sin(this.elapsed * 10) * 0.6;
      this.ring.setColor(0x35e0ff);
    } else {
      this.lampMat.emissive.setHex(0xffc060);
      this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.elapsed * 3) * 0.2;
      this.ring.setColor(0xffc060);
    }
    this.setHud(`LEAN DROP ${this.drops}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${this.leaning ? 'LEANING - drop!' : 'UPRIGHT - wait'}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      leaning: this.leaning, lean: Number(this.lean.toFixed(3)), drops: this.drops,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), hasCar: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).docksContainerShuffle;
  }
}
