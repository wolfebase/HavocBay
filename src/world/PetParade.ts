/**
 * S273 — The Bayline Pet Parade. Every day 11:00–11:40, 40 costumed pets
 * (dogs, cats, rabbits in 4 colour schemes) with handlers crawl the south
 * pavement (z=11.5) along the avenue from x=-246 to x=246, leaving both
 * road lanes free. A start arch at the west end stands on the pavement
 * corners (posts 11.5 m from both road lines, crossbeam underside 8.7 m),
 * a prize ring with 3 judges sits at (262, 13.5) on the pavement east of
 * the last checkpoint, and balloon lines, checkpoint rings and cheering
 * peds all stand on the pavement beside the road. Press E at the south
 * arch post to enter with your adopted dog, a befriended cat, or a
 * 5-dollar loaner: follow 6 checkpoints in order, then hold your pet in
 * the prize ring for 20 s to win 100–300 dollars. Outside the window the
 * arch and ring stay as quiet street dressing.
 * Perf: pets + player pet in one InstancedMesh, handlers in one InstancedMesh,
 * arch / ring / judges / balloon lines / checkpoint rings in one merged mesh:
 * 3 draws total, no per-frame allocation, skipped when far away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dress, type Herd } from '../render/AnimalKit';
import { COLLAR, collarGeometry, gear, leashGeometry, NOWHERE } from '../render/FolkGear';
import { crowd, dressPeople, type Crowd } from '../render/PeopleKit';

const RUN_TIME = 180; // seconds for the 500 m and the prize ring
const START_H = 11, END_H = 11.667; // 11:00–11:40
const X0 = -246, X1 = 246, MAX_DIST = 600;
const PETS = 40;
const SIDE = 11.5; // pavement offset: 11.5 m from a road centre (road half-width 9 m)
const ARCH_X = -234.5, ARCH_Z = SIDE; // south arch post / entry point
const RING_X = 262, RING_Z = 13.5, RING_R = 4, RING_HOLD = 20;
const CHECKPOINTS = [-164, -82, 0, 82, 164, 246];
const SCHEMES = [0xd81f2b, 0x2ec4ff, 0xffd23e, 0x35e08a]; // red / blue / gold / green costumes
const PET_KINDS = ['dog', 'cat', 'rabbit'];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) geo.rotateX(rx);
  if (ry) geo.rotateY(ry);
  if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  parts.push(tint(geo, hex));
}

/** One low-poly quadruped (body, head, ears, legs, tail, costume collar). */
function petGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.72, 0.42, 0.38), 0x8a8f99, 0, 0.42, 0);
  part(p, new THREE.BoxGeometry(0.34, 0.32, 0.32), 0x9aa0aa, 0.46, 0.62, 0);
  part(p, new THREE.BoxGeometry(0.12, 0.22, 0.06), 0x6b7280, 0.42, 0.86, 0.09);
  part(p, new THREE.BoxGeometry(0.12, 0.22, 0.06), 0x6b7280, 0.42, 0.86, -0.09);
  part(p, new THREE.BoxGeometry(0.1, 0.08, 0.1), 0x111111, 0.64, 0.56, 0);
  for (const lx of [-0.26, 0.26]) for (const lz of [-0.12, 0.12])
    part(p, new THREE.BoxGeometry(0.11, 0.32, 0.11), 0x555b66, lx, 0.16, lz);
  part(p, new THREE.CylinderGeometry(0.05, 0.05, 0.4, 6), 0x6b7280, -0.48, 0.52, 0, 0, 0, -0.7);
  part(p, new THREE.TorusGeometry(0.13, 0.05, 6, 10), 0xffd23e, 0.28, 0.58, 0, 0, Math.PI / 2);
  return mergeGeometries(p, false)!;
}

/** One standing handler (legs, torso, head, hat, leash hand). */
function handlerGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.26, 0.85, 0.26), 0x23262e, 0, 0.43, 0.11);
  part(p, new THREE.BoxGeometry(0.26, 0.85, 0.26), 0x23262e, 0, 0.43, -0.11);
  part(p, new THREE.BoxGeometry(0.52, 0.8, 0.34), 0xd8dce2, 0, 1.25, 0);
  part(p, new THREE.SphereGeometry(0.26, 10, 8), 0xe8b88a, 0, 1.92, 0);
  part(p, new THREE.CylinderGeometry(0.28, 0.28, 0.09, 12), 0xd81f2b, 0, 2.14, 0);
  part(p, new THREE.BoxGeometry(0.14, 0.55, 0.14), 0x8a5a2b, 0.32, 1.4, 0);
  return mergeGeometries(p, false)!;
}

/** A person figure for judges / cheering peds, merged into the static kit. */
function figure(parts: THREE.BufferGeometry[], x: number, z: number, shirt: number, hat: number) {
  part(parts, new THREE.BoxGeometry(0.3, 0.95, 0.3), 0x23262e, x, 0.48, z + 0.12);
  part(parts, new THREE.BoxGeometry(0.3, 0.95, 0.3), 0x23262e, x, 0.48, z - 0.12);
  part(parts, new THREE.BoxGeometry(0.58, 0.9, 0.68), shirt, x, 1.4, z);
  part(parts, new THREE.SphereGeometry(0.32, 10, 8), 0xe8b88a, x, 2.15, z);
  part(parts, new THREE.CylinderGeometry(0.34, 0.34, 0.1, 12), hat, x, 2.46, z);
}

const UP = new THREE.Vector3(0, 1, 0);

export class PetParade implements System {
  private collars!: THREE.InstancedMesh; private leashes!: THREE.InstancedMesh; private tie = new THREE.Vector3(); private fist = new THREE.Vector3(); private mid = new THREE.Vector3();
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  private staticMesh!: THREE.Mesh;
  private boxFans!: THREE.Mesh; private fans!: Crowd; private handlers!: Crowd; private cheering = false; // real people, see docs/COOKBOOK.md R25
  private staticMat!: THREE.MeshStandardMaterial;
  private petMesh!: THREE.InstancedMesh;
  private handlerMesh!: THREE.InstancedMesh;
  private petMat!: THREE.MeshStandardMaterial;
  private handlerMat!: THREE.MeshStandardMaterial;
  private mat4 = new THREE.Matrix4();
  private posTmp = new THREE.Vector3();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(0, Math.PI / 2, 0);
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private petX = new Float32Array(PETS + 1);
  private petZ = new Float32Array(PETS + 1);
  private petPhase = new Float32Array(PETS + 1);
  private petKind = new Uint8Array(PETS + 1);
  private headX = X0;
  private active = false;
  private announced = false;
  private entered = false;
  private done = false;
  private entryKind = 'loaner';
  private checkpoint = 0;
  private ringHold = 0;
  private dayKey = -1;
  private playerPetX = 0;
  private playerPetZ = 0;

  constructor(private game: Game) {
    (game as any).petParade = this;
    const scene = game.gfx.scene;
    const parts: THREE.BufferGeometry[] = [], boxes: THREE.BufferGeometry[] = [], stand: number[][] = []; // x, z, yaw of judges and fans
    // Start arch at (-234.5, z=±11.5): posts on the pavement corners, 11.5 m
    // from both road lines (x=-246 and z=0); crossbeam underside 8.7 m, so
    // the beam over the road clears the camera; banner is a side sign on
    // the south post, not a board hanging over the lanes.
    for (const s of [-1, 1]) {
      part(parts, new THREE.BoxGeometry(0.7, 9.4, 0.7), 0xd81f2b, ARCH_X, 4.7, s * SIDE);
      part(parts, new THREE.BoxGeometry(0.74, 1.1, 0.74), 0xffffff, ARCH_X, 1.2, s * SIDE);
      part(parts, new THREE.BoxGeometry(0.74, 1.1, 0.74), 0xffffff, ARCH_X, 4.7, s * SIDE);
      part(parts, new THREE.BoxGeometry(0.74, 1.1, 0.74), 0xffffff, ARCH_X, 8.2, s * SIDE);
    }
    part(parts, new THREE.BoxGeometry(0.6, 0.7, 23.6), 0x2ec4ff, ARCH_X, 9.05, 0);
    part(parts, new THREE.BoxGeometry(0.1, 1.3, 2.4), 0xffd23e, ARCH_X, 2.4, SIDE + 0.6);
    // Prize ring at (262, 13.5): disc spans x 258..266 (12 m east of the
    // x=246 road) and z 9.5..17.5 (clear of the z=0 road). Judges on the
    // south/east pavement arc only.
    part(parts, new THREE.TorusGeometry(RING_R, 0.09, 6, 32), 0xffd23e, RING_X, 0.35, RING_Z, Math.PI / 2);
    part(parts, new THREE.CylinderGeometry(RING_R + 0.4, RING_R + 0.4, 0.12, 24), 0xb45cff, RING_X, 0.06, RING_Z);
    part(parts, new THREE.CylinderGeometry(1.1, 1.1, 0.14, 16), 0xffd23e, RING_X, 0.14, RING_Z);
    for (let i = 0; i < 3; i++) {
      const a = [-0.6, 0.9, 2.2][i];
      figure(boxes, RING_X + Math.cos(a) * (RING_R + 1.6), RING_Z + Math.sin(a) * (RING_R + 1.6),
        SCHEMES[i % SCHEMES.length], 0x23262e);
      stand.push([RING_X + Math.cos(a) * (RING_R + 1.6), RING_Z + Math.sin(a) * (RING_R + 1.6), Math.atan2(-Math.cos(a), -Math.sin(a))]);
    }
    // Balloon lines: poles every 82 m + sagging string (thin slanted boxes) + balloons.
    const balloonCols = [0xd81f2b, 0x2ec4ff, 0xffd23e, 0x35e08a, 0xb45cff];
    // Poles and strings run along the pavement at z=±11.5, offset 11.5 m
    // east of each road line, so nothing stands in or hangs over a lane.
    for (let x = -246; x <= 246; x += 82) {
      const px = x + SIDE;
      for (const s of [-1, 1]) {
        // Poles stand on the pavement corner; the string between them crosses
        // the next road line, so it rides at y=8.6 (underside 8.575 m).
        part(parts, new THREE.CylinderGeometry(0.09, 0.09, 9.0, 6), 0x8a5a2b, px, 4.5, s * SIDE);
        part(parts, new THREE.SphereGeometry(0.65, 12, 9), balloonCols[((x + 246) / 82 + (s > 0 ? 1 : 0)) % balloonCols.length],
          px, 9.8, s * SIDE);
      }
      part(parts, new THREE.BoxGeometry(82, 0.05, 0.05), 0xd8d8d8, px + 41, 8.6, -SIDE);
      part(parts, new THREE.BoxGeometry(82, 0.05, 0.05), 0xd8d8d8, px + 41, 8.6, SIDE);
    }
    // Checkpoint rings (gold) on the south pavement at (cx+11.5, 11.5),
    // signpost south of each ring; plus cheering peds in pairs on both
    // pavements, pushed 11.5 m off any road line.
    for (const cx of CHECKPOINTS) {
      part(parts, new THREE.TorusGeometry(2.2, 0.08, 6, 20), 0xffd23e, cx + SIDE, 0.3, SIDE, Math.PI / 2);
      part(parts, new THREE.CylinderGeometry(0.07, 0.07, 3.2, 6), 0x8a8f99, cx + SIDE, 1.6, SIDE + 2.6);
      part(parts, new THREE.SphereGeometry(0.22, 8, 6), 0xffd23e, cx + SIDE, 3.3, SIDE + 2.6);
    }
    for (let i = 0; i < 30; i++) {
      let x = -230 + (i % 15) * 32 + ((i * 37) % 11) - 5;
      const nearLine = Math.abs(x - Math.round(x / 82) * 82);
      if (nearLine < SIDE) x = Math.round(x / 82) * 82 + (x >= Math.round(x / 82) * 82 ? SIDE : -SIDE);
      const z = i % 2 ? SIDE : -SIDE;
      figure(boxes, x, z, SCHEMES[i % 4], i % 3 ? 0xffd23e : 0x2ec4ff); stand.push([x, z, z > 0 ? Math.PI : 0]);
    }
    const merged = mergeGeometries(parts, false)!;
    this.staticMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.1 });
    this.staticMesh = new THREE.Mesh(merged, this.staticMat);
    this.staticMesh.name = 'pet-parade-kit';
    this.staticMesh.castShadow = true;
    scene.add(this.staticMesh);
    this.boxFans = new THREE.Mesh(mergeGeometries(boxes, false)!, this.staticMat); this.boxFans.name = 'pet-parade-fans'; this.boxFans.castShadow = true; scene.add(this.boxFans);
    this.fans = crowd('casual', stand.length, { owner: this.staticMesh, look: (i) => i < 3 ? { top: 0xf4f0e6, jacket: 0x23262e, dress: false, tie: 'bow' } : { top: SCHEMES[(i - 3) % 4] } });
    stand.forEach((s, i) => this.fans.setAt(i, s[0], 0, s[1], s[2]));

    this.petMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.05 });
    this.petMesh = new THREE.InstancedMesh(petGeometry(), this.petMat, PETS + 1);
    this.petMesh.name = 'pet-parade-pets';
    this.petMesh.frustumCulled = false;
    this.handlerMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 });
    this.handlerMesh = new THREE.InstancedMesh(handlerGeometry(), this.handlerMat, PETS + 1);
    this.handlerMesh.name = 'pet-parade-handlers';
    this.handlerMesh.frustumCulled = false;
    for (let i = 0; i <= PETS; i++) {
      this.petPhase[i] = i * 1.37;
      this.petKind[i] = i % 3;
      this.tmpColor.setHex(SCHEMES[i % SCHEMES.length]);
      this.petMesh.setColorAt(i, this.tmpColor);
      this.handlerMesh.setColorAt(i, this.tmpColor.setHSL((i * 0.618) % 1, 0.55, 0.55));
    }
    if (this.petMesh.instanceColor) this.petMesh.instanceColor.needsUpdate = true;
    if (this.handlerMesh.instanceColor) this.handlerMesh.instanceColor.needsUpdate = true;
    this.petMesh.visible = false;
    this.handlerMesh.visible = false;
    scene.add(this.petMesh);
    this.realHerd = dress(this.petMesh, 'dog', { trial: true, owner: this.petMesh, yaw: Math.PI / 2, ground: true });
    this.collars = gear(collarGeometry(), PETS + 1, scene, 'pet-parade-collars', (i) => SCHEMES[i % SCHEMES.length]);
    this.leashes = gear(leashGeometry(), (PETS + 1) * 2, scene, 'pet-parade-leashes', (i) => SCHEMES[(i >> 1) % SCHEMES.length]);
    scene.add(this.handlerMesh);
    this.handlers = dressPeople(this.handlerMesh, 'casual', { owner: this.handlerMesh });
    this.handlers.after = () => this.placeLeashes();
  }

  debug() {
    return {
      active: this.active, visible: this.petMesh.visible || this.staticMesh.visible,
      pets: PETS, entered: this.entered, checkpoint: this.checkpoint,
      ringHold: +this.ringHold.toFixed(1), headX: +this.headX.toFixed(1),
      entryKind: this.entryKind, tod: +this.game.gfx.timeOfDay.toFixed(3),
    };
  }

  /** real dogs only: collar round the neck, the leash hangs a little between its ring and the handler's right fist */
  private placeLeashes() {
    const dogs = this.realHerd, on = !!dogs?.ready && this.petMesh.visible; this.collars.visible = this.leashes.visible = on; if (!on) return;
    for (let i = 0; i <= PETS; i++) {
      const b = dogs!.beasts[i];
      if (!b.on || !this.handlers.hand(i, this.mat4)) { this.collars.setMatrixAt(i, NOWHERE); this.leashes.setMatrixAt(i * 2, NOWHERE); this.leashes.setMatrixAt(i * 2 + 1, NOWHERE); continue; }
      this.fist.setFromMatrixPosition(this.mat4);
      this.mat4.compose(this.posTmp.set(b.x, b.y, b.z), this.quat.setFromAxisAngle(UP, b.sy), this.scl.setScalar(b.scale)); this.collars.setMatrixAt(i, this.mat4);
      this.tie.copy(COLLAR).applyMatrix4(this.mat4); this.mid.lerpVectors(this.fist, this.tie, 0.55).y -= 0.12;
      this.leash(i * 2, this.fist, this.mid); this.leash(i * 2 + 1, this.mid, this.tie);
    }
    this.collars.instanceMatrix.needsUpdate = this.leashes.instanceMatrix.needsUpdate = true;
  }
  private leash(n: number, a: THREE.Vector3, b: THREE.Vector3) {
    this.quat.setFromRotationMatrix(this.mat4.lookAt(b, a, UP)); // z from a to b
    this.leashes.setMatrixAt(n, this.mat4.compose(a, this.quat, this.scl.set(1, 1, a.distanceTo(b))));
  }

  private inWindow(): boolean {
    const tod = this.game.gfx.timeOfDay;
    return tod >= START_H && tod < END_H;
  }

  private entrySource(): string {
    try {
      const saved = JSON.parse(localStorage.getItem('havocbay-dog') ?? 'null') as { name?: string } | null;
      if (saved?.name) return 'dog';
    } catch { /* storage unavailable */ }
    const cats = (this.game as any).cats;
    if (cats && typeof cats.debug === 'function') {
      try { if (cats.debug().befriended) return 'cat'; } catch { /* cats not ready */ }
    }
    return 'loaner';
  }

  private runLeft = 0;
  private enter = () => this.tryEnter();
  dispose() {
    this.stop(); this.fans.dispose(); this.handlers.dispose(); this.realHerd?.dispose();
    for (const m of [this.staticMesh, this.boxFans, this.petMesh, this.handlerMesh, this.collars, this.leashes]) { m.removeFromParent(); m.geometry.dispose(); }
  }
  busy() { return this.entered; }
  stop() { if (this.entered) this.leave('You left the parade'); }
  /** out of the run without a prize; the arch takes you again until 11:40 */
  private leave(text: string) {
    this.entered = false; this.checkpoint = 0; this.ringHold = 0;
    this.game.bus.emit('mission', { kind: 'fail', id: 'pet-parade', text });
  }

  private tryEnter() {
    const p = this.game.player;
    if (p.vehicle || this.done) return;
    if (Math.hypot(p.position.x - ARCH_X, p.position.z - ARCH_Z) > 5) return;
    const kind = this.entrySource();
    if (kind === 'loaner') {
      if (p.cash < 5) { this.game.bus.emit('toast', { big: 'PET PARADE', small: 'Loaner pet costs 5 dollars' }); return; }
      this.game.bus.emit('cash', { amount: -5, reason: 'Pet parade loaner' });
    }
    this.entered = true; this.runLeft = RUN_TIME;
    this.entryKind = kind;
    this.checkpoint = 0;
    this.ringHold = 0;
    this.playerPetX = p.position.x - 2;
    this.playerPetZ = p.position.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'pet-parade', text: 'Pet parade: 6 gold rings, then the prize ring' });
    const label = kind === 'dog' ? 'your adopted dog' : kind === 'cat' ? 'your cat friend' : 'a loaner pet';
    this.game.bus.emit('toast', { big: 'PET PARADE', small: `Entered with ${label} - follow the gold checkpoints` });
  }

  private placePet(i: number, x: number, z: number, bob: number) {
    const scale = this.petKind[i] === 2 ? 0.72 : this.petKind[i] === 1 ? 0.82 : 1.0;
    this.quat.setFromEuler(this.euler);
    this.mat4.compose(this.posTmp.set(x, Math.abs(Math.sin(bob)) * 0.05, z), this.quat,
      this.scl.set(scale, scale, scale));
    this.petMesh.setMatrixAt(i, this.mat4);
    // Handler walks beside the pet (which is on their right, the leash hand), facing +x, bobbing on the same stride.
    this.quat.setFromEuler(this.euler);
    this.mat4.compose(this.posTmp.set(x + 0.6, Math.abs(Math.sin(bob + 1.2)) * 0.04, z - 0.6),
      this.quat, this.scl.set(1, 1, 1));
    this.handlerMesh.setMatrixAt(i, this.mat4);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const dayKey = Math.floor(g.time / 86400);
    if (dayKey !== this.dayKey) { this.dayKey = dayKey; this.done = false; this.entered = false; this.checkpoint = 0; this.ringHold = 0; }
    const active = this.inWindow();
    this.active = active;
    const nearParade = Math.hypot(p.x - this.headX, p.z) < MAX_DIST || Math.abs(p.x - RING_X) < MAX_DIST;
    this.staticMesh.visible = true; // arch + ring are street dressing all day
    this.boxFans.visible = !this.fans.ready;
    if (active !== this.cheering) { this.cheering = active; for (let i = 0; i < this.fans.count; i++) this.fans.act(i, !active ? 'stand' : i < 3 || i % 3 === 0 ? 'clap' : i % 3 === 1 ? 'cheer' : 'stand'); }
    this.petMesh.visible = this.handlerMesh.visible = this.entered || active && nearParade;
    if (!active && !this.entered) { // who is on the way may finish: the parade itself is over in 40 seconds, the course takes 95
      this.done = false;
      this.announced = false;
      return;
    }
    const frac = active ? (g.gfx.timeOfDay - START_H) / (END_H - START_H) : 1;
    this.headX = X0 + frac * (X1 - X0);
    if (!this.announced && Math.hypot(p.x - this.headX, p.z) <= MAX_DIST) {
      this.announced = true;
      g.bus.emit('toast', { big: 'PET PARADE', small: 'Costumed pets crawl the avenue 11:00-11:40 - enter at the arch' });
    }
    if (nearParade) {
      for (let i = 0; i < PETS; i++) {
        this.petX[i] = this.headX - i * 2.3;
        this.petZ[i] = SIDE + Math.sin(g.time * 2.2 + this.petPhase[i]) * 0.25; // south pavement, not the lanes
        this.placePet(i, this.petX[i], this.petZ[i], g.time * 6 + this.petPhase[i]);
      }
      this.petMesh.instanceMatrix.needsUpdate = true;
      this.handlerMesh.instanceMatrix.needsUpdate = true;
    }
    // Player entry + personal pet.
    if (active && !this.done && !this.entered && !g.player.vehicle && Math.hypot(p.x - ARCH_X, p.z - ARCH_Z) <= 5) {
      const label = this.entrySource() === 'loaner' ? 'Join the pet parade with a loaner pet - 5 dollars' : 'Join the pet parade with your pet';
      (g as any).interact?.offer?.({ id: 'pet-parade', x: ARCH_X, y: p.y, z: ARCH_Z, r: 5, label, act: this.enter });
    }
    if (!this.entered) return;
    if ((this.runLeft -= dt) <= 0) { this.leave('Too slow: the prize ring has closed'); return; }
    const leadX = this.playerPetX, leadZ = this.playerPetZ;
    const dx = p.x - leadX, dz = p.z - leadZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.6) {
      const step = Math.min(dist - 1.2, 7 * dt);
      this.playerPetX += (dx / dist) * step;
      this.playerPetZ += (dz / dist) * step;
    }
    if (this.petMesh.visible) {
      this.placePet(PETS, this.playerPetX, this.playerPetZ, g.time * 7);
      this.petMesh.instanceMatrix.needsUpdate = true;
      this.handlerMesh.instanceMatrix.needsUpdate = true;
    }
    // Checkpoint chase, then the 20 s prize-ring hold.
    if (this.checkpoint < CHECKPOINTS.length) {
      const cx = CHECKPOINTS[this.checkpoint] + SIDE, cz = SIDE;
      if (Math.hypot(p.x - cx, p.z - cz) < 5) {
        this.checkpoint++;
        g.bus.emit('toast', { big: `CHECKPOINT ${this.checkpoint}/6`, small: this.checkpoint < 6 ? 'Next gold ring ahead' : 'All checkpoints - hold the prize ring at the east end' });
      } else {
        g.frameBlips.push({ x: cx, z: cz, color: '#ffd23e', size: 14 });
      }
      return;
    }
    g.frameBlips.push({ x: RING_X, z: RING_Z, color: '#b45cff', size: 14 });
    if (Math.hypot(p.x - RING_X, p.z - RING_Z) < RING_R) {
      this.ringHold += dt;
      if (this.ringHold >= RING_HOLD) {
        const pay = 100 + Math.floor(Math.random() * 201);
        this.entered = false;
        this.done = true;
        g.bus.emit('cash', { amount: pay, reason: 'Pet parade prize' });
        g.bus.emit('mission', { kind: 'pass', id: 'pet-parade', text: 'Pet parade won' });
        g.bus.emit('toast', { big: 'PARADE WINNER', small: `Judges loved your ${this.entryKind} - +${pay} dollars` });
      }
    } else if (this.ringHold > 0) {
      g.bus.emit('toast', { big: 'PRIZE RING', small: 'Stay in the ring for 20 seconds to win' });
      this.ringHold = 0;
    }
  }
}
