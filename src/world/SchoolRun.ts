/**
 * S535 — The school run: kids, swings and the crossing. An overlay on the
 * existing Bayline Primary School (RoomSchool, id 'school'): it never rebuilds
 * the school or its playground, it only adds the morning/afternoon life around
 * the north door at (-41, 115) and the crossing-guard post at (-41, 106).
 *
 * 07:00-09:00 and 14:00-16:00, 12 low-poly kids (one InstancedMesh, same
 * chibi proportions as RoomSchool's kids) walk in groups of 3-5 from the
 * playground to the school door, with 2 parents following behind the first
 * two groups. Outside those windows the figures hide and the crossing is quiet.
 *
 * DO: an interact offer at the post starts a 3-minute guard shift. Stand near
 * the post and tap A/D to face traffic as a crossing window opens; 6 safe
 * crossings pay between PAY.job and PAY.gig (faster finish pays more), and
 * while you are on shift AI traffic within 15 m is damped to 3 m/s.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { offerOrLegacy } from '../systems/InteractCompat';

export const SCHOOL_RUN_ANCHOR = { x: -41, z: 106, r: 80 };

const CX = -41;            // school block centre x
const DOOR = { x: -41, z: 115.6 };
const POST = { x: -41, z: 106 };
const ROAD_Z = 82;         // nearest road (runs along x)
const N_KIDS = 12;
const N_FIGS = N_KIDS + 2;  // + 2 parents
const SHIFT = 180;          // seconds
const NEED = 6;
const WINDOW = 4;           // seconds a crossing window stays open
const COLS = [0xe84a4a, 0x2f8ac8, 0xe8b838, 0x3aa86a, 0x8a5ac8, 0xe87a3a,
  0x3ab8b0, 0xd84a9a, 0x7a8c2f, 0x4a6ad8, 0xe86a2a, 0x4ac88a];
const PARENT_COLS = [0x5a3a6a, 0x8a2f2f];
const SHIRT = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}

/** One merged chibi figure: white torso (tinted per-instance), head, legs, arms, backpack. */
function figureGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => p.push(tint(flat(g), hex));
  add(new THREE.BoxGeometry(0.36, 0.34, 0.22).translate(0, 0.5, 0), 0xffffff);
  add(new THREE.BoxGeometry(0.24, 0.26, 0.24).translate(0, 0.8, 0), 0xf0c8a0);
  add(new THREE.BoxGeometry(0.13, 0.34, 0.15).translate(-0.09, 0.17, 0), 0x2a3040);
  add(new THREE.BoxGeometry(0.13, 0.34, 0.15).translate(0.09, 0.17, 0), 0x2a3040);
  add(new THREE.BoxGeometry(0.09, 0.3, 0.12).translate(-0.25, 0.5, 0), 0xd8b88a);
  add(new THREE.BoxGeometry(0.09, 0.3, 0.12).translate(0.25, 0.5, 0), 0xd8b88a);
  add(new THREE.BoxGeometry(0.26, 0.3, 0.12).translate(0, 0.52, -0.2), 0xe8b838); // backpack
  return mergeGeometries(p, false)!;
}

interface Fig {
  x: number; z: number; yaw: number; speed: number;
  homeX: number; homeZ: number; group: number; phase: number;
}

export class SchoolRun implements System {
  static anchor = SCHOOL_RUN_ANCHOR;
  private group = new THREE.Group();
  private figs!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private people: Fig[] = [];
  private dummy = new THREE.Object3D();
  private sign!: THREE.Group;
  private signMat = mats.unique({ color: 0xd83a2a, emissive: 0xd83a2a, emissiveIntensity: 0.7, roughness: 0.5 });
  private panel: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private lastBody = '';
  private visible = false;
  private guarding = false;
  private left = 0;
  private crossings = 0;
  private nextWindow = 3;
  private window = 0;
  private served = false;
  private signYaw = 0;
  private cycle = 0; // seconds elapsed in the current school window
  private lastInWindow = false;
  private wasVisible = false;
  private slowed = 0;

  constructor(private game: Game) {
    (game as any).schoolRun = this;
    this.group.name = 'school-run';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildFigures();
    const root = this.game.hud?.region?.('bc') ?? document.body;
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'text-align:center;color:#ffe9b8;font-family:Rajdhani,sans-serif;font-size:18px;font-weight:700;letter-spacing:1px;text-shadow:0 2px 6px #000;pointer-events:none;display:none';
    this.pBody = document.createElement('div');
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:5px;width:100%;background:linear-gradient(90deg,#3aa86a,#ffd76a);border-radius:2px;margin-top:4px;transition:width .2s';
    this.panel.append(this.pBody, this.pFill);
    root.appendChild(this.panel);
  }

  debug() {
    return {
      active: this.inWindow(), visible: this.visible, kids: this.people.length,
      guarding: this.guarding, crossings: this.crossings,
      left: Math.max(0, Math.round(this.left)), slowed: this.slowed,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private inWindow() {
    const h = this.game.gfx.timeOfDay;
    return (h >= 7 && h < 9) || (h >= 14 && h < 16);
  }

  private buildKit() {
    const k = new DressKit(256);
    // Zebra crossing across the road at z=82 (bars run along x, spaced along z).
    for (let z = ROAD_Z - 6; z <= ROAD_Z + 6; z += 2.6) k.box(CX, 0.19, z, 11, 0.02, 1.3, 0xf4f4ee, 0, 0, 4);
    // Stop line + crossing mouths on the sidewalk path to the post.
    k.box(CX, 0.19, POST.z + 2.4, 4.6, 0.02, 0.7, 0xd83a2a, 0, 0, 4);
    for (const s of [-1, 1]) k.box(CX + s * 2.6, 0.19, ROAD_Z + 7.6, 0.7, 0.02, 9, 0xd8d8d0, 0, 0, 4);
    // Bunting between two playground posts (visual only, hangs above the path).
    k.prism(-49, 0, 112, 0.07, 2.6, 0x8a8e92, 6);
    k.prism(-33, 0, 112, 0.07, 2.6, 0x8a8e92, 6);
    for (let i = 0; i < 8; i++) {
      const t = i / 7, x = -49 + t * 16, z = 112, y = 2.55 - Math.sin(t * Math.PI) * 0.55;
      k.box(x, y - 0.18, z, 0.55, 0.36, 0.04, COLS[i % COLS.length]);
    }
    k.flush(this.group, 'school-run-kit', sharedDressMaterial(), 420, false);
    // Rotating STOP sign on the guard post (unique material: it pulses at night).
    this.sign = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.1, 8), mats.std({ color: 0x333333, roughness: 0.6, metalness: 0.6 }));
    pole.position.y = 1.05; pole.castShadow = false; pole.matrixAutoUpdate = false; pole.updateMatrix();
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.72, 0.06), this.signMat);
    face.position.y = 1.75; face.castShadow = false; face.matrixAutoUpdate = false; face.updateMatrix();
    this.sign.add(pole, face);
    this.sign.position.set(POST.x, 0.18, POST.z);
    this.sign.name = 'school-run-stop-sign';
    this.group.add(this.sign);
  }

  private buildFigures() {
    this.figs = new THREE.InstancedMesh(figureGeometry(), mats.std({ vertexColors: true, roughness: 0.7 }), N_FIGS);
    this.figs.name = 'school-run-people';
    this.figs.frustumCulled = false;
    this.figs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_FIGS; i++) {
      const kid = i < N_KIDS;
      // Groups of 3-5: 4, 4, 4 kids; parents trail groups 0 and 1.
      const group = kid ? (i < 4 ? 0 : i < 8 ? 1 : 2) : i - N_KIDS;
      const homeX = -52 + (i % 6) * 4.4 + ((i * 7) % 3) * 0.7;
      const homeZ = 108.5 + ((i * 5) % 4) * 1.1;
      this.people.push({
        x: homeX, z: homeZ, yaw: Math.PI, speed: 1.1 + (i % 4) * 0.12,
        homeX, homeZ, group, phase: group * 3.2 + (i % 4) * 0.45,
      });
      this.dummy.position.set(0, -10, 0); this.dummy.updateMatrix();
      this.figs.setMatrixAt(i, this.dummy.matrix);
      this.figs.setColorAt(i, SHIRT.setHex(kid ? COLS[i] : PARENT_COLS[i - N_KIDS]));
    }
    this.figs.instanceMatrix.needsUpdate = true;
    if (this.figs.instanceColor) this.figs.instanceColor.needsUpdate = true;
    this.group.add(this.figs);
    this.folk = dressPeople(this.figs, 'casual', { trial: true, owner: this.figs, scale: 0.74, look: (i) => (i < N_KIDS ? { beard: false, jacket: null, tie: null, coat: false, bag: 'pack', skirt: undefined, dress: false } : { bag: null }) });
  }

  /** Walk from playground home to the door, linger, walk back. Phase offsets keep groups together. */
  private stepPeople(dt: number) {
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      const t = (this.cycle + p.phase) % 14; // 14 s loop: out, linger, back
      let tx: number, tz: number, speed = p.speed;
      const doorX = DOOR.x + ((i % 5) - 2) * 0.6, doorZ = DOOR.z - Math.floor(i / 5) * 0.65; // a spot each, not all on one point
      if (t < 5.2) { tx = doorX; tz = doorZ; }               // walk to door
      else if (t < 8.2) { tx = doorX; tz = doorZ; speed = 0; } // inside the gate
      else { tx = p.homeX; tz = p.homeZ; speed = p.speed * 0.85; } // back to play
      if (speed > 0) {
        const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
        if (d > 0.25) {
          const step = Math.min(d, speed * dt);
          p.x += (dx / d) * step; p.z += (dz / d) * step;
          p.yaw = Math.atan2(dx, dz);
        }
      }
      const parent = i >= N_KIDS;
      const bob = speed > 0 ? Math.abs(Math.sin(this.game.time * 7 + i * 1.3)) * 0.03 : Math.sin(this.game.time * 1.6 + i) * 0.012;
      this.dummy.position.set(p.x, 0.18 + bob, p.z);
      this.dummy.rotation.set(0, p.yaw, 0);
      this.dummy.scale.setScalar(parent ? 1.35 : 0.92);
      this.dummy.updateMatrix();
      this.figs.setMatrixAt(i, this.dummy.matrix);
    }
    this.figs.instanceMatrix.needsUpdate = true;
  }

  private hidePeople() {
    for (let i = 0; i < N_FIGS; i++) {
      this.dummy.position.set(0, -10, 0); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.figs.setMatrixAt(i, this.dummy.matrix);
    }
    this.figs.instanceMatrix.needsUpdate = true;
  }

  private startGuard() {
    this.guarding = true; this.left = SHIFT; this.crossings = 0;
    this.nextWindow = 2.5; this.window = 0; this.served = false;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'GUARD SHIFT STARTED', small: 'Stay by the post - tap A/D as each kid crosses' });
  }

  private endGuard(ok: boolean) {
    this.guarding = false; this.window = 0; this.slowed = 0;
    this.panel.style.display = 'none';
    if (ok) {
      const pay = PAY.job + Math.round((this.left / SHIFT) * (PAY.gig - PAY.job));
      this.game.bus.emit('cash', { amount: pay, reason: 'school crossing guard' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `6 safe crossings - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.crossings} of ${NEED} crossings - no pay` });
    }
  }

  private updateGuard(dt: number) {
    this.left -= dt;
    if (this.left <= 0) { this.endGuard(false); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - POST.x, p.z - POST.z) > 10) this.window = 0; // stepped away: window lost
    if (this.game.input.pressed('KeyA')) this.signYaw += 0.55;
    if (this.game.input.pressed('KeyD')) this.signYaw -= 0.55;
    this.sign.rotation.y = this.signYaw;
    if (this.window > 0) {
      this.window -= dt;
      if (this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD')) this.served = true;
      if (this.window <= 0) {
        if (this.served && Math.hypot(p.x - POST.x, p.z - POST.z) <= 10) {
          this.crossings++;
          this.game.bus.emit('toast', { big: 'SAFE CROSSING', small: `${this.crossings} of ${NEED} kids across` });
        }
        if (this.crossings >= NEED) { this.endGuard(true); return; }
        this.nextWindow = 6 + Math.random() * 3; this.window = 0; this.served = false;
      }
    } else {
      this.nextWindow -= dt;
      if (this.nextWindow <= 0) { this.window = WINDOW; this.served = false; }
    }
    const body = `CROSSINGS ${this.crossings}/${NEED} - ${Math.ceil(this.left)} s - ${this.window > 0 ? (this.served ? 'KID SAFE!' : 'TAP A/D NOW!') : 'wait for the next kid...'}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.max(0, this.left / SHIFT * 100).toFixed(1)}%`;
  }

  /** fixedUpdate runs after Traffic's, so damping here wins this physics step. */
  fixedUpdate(_dt: number) {
    if (!this.guarding || !this.game.vehicles) return;
    const p = this.game.player.position;
    let n = 0;
    for (const v of this.game.vehicles) {
      if (v.destroyed || v.driver !== 'ai' || !v.body) continue;
      if (Math.hypot(v.position.x - p.x, v.position.z - p.z) > 15) continue;
      const lv = v.body.linvel();
      const sp = Math.hypot(lv.x, lv.z);
      if (sp > 3) {
        const k = 3 / sp;
        v.body.setLinvel({ x: lv.x * k, y: lv.y, z: lv.z * k }, true);
        n++;
      }
    }
    this.slowed = n;
  }

  update(dt: number) {
    const inWin = this.inWindow();
    if (inWin !== this.lastInWindow) { this.lastInWindow = inWin; this.cycle = 0; }
    if (inWin) this.cycle += dt;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - POST.z) < 600;
    this.visible = inWin && near;
    this.group.visible = this.visible || this.guarding;
    if (!this.visible && this.wasVisible) this.hidePeople();
    this.wasVisible = this.visible;
    this.signMat.emissiveIntensity = this.guarding ? 1.6 + Math.sin(this.game.time * 6) * 0.5 : 0.7 + this.game.gfx.night * 0.4;
    if (this.visible) this.stepPeople(dt);
    if (this.guarding) { this.updateGuard(dt); return; }
    if (!this.visible || this.game.player.vehicle) return;
    if (Math.hypot(p.x - POST.x, p.z - POST.z) < 3.2) {
      offerOrLegacy(this.game, {
        id: 'school-run-guard', x: POST.x, y: 1.2, z: POST.z, r: 3.2,
        label: 'Crossing-guard shift (3 min, 6 crossings)', act: () => this.startGuard(),
      });
    }
  }

  dispose() {
    this.folk?.dispose();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry?.dispose(); }
    });
    this.game.gfx.scene.remove(this.group);
    this.signMat.dispose();
    this.panel.remove();
    delete (this.game as any).schoolRun;
  }
}
