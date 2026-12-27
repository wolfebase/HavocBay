/**
 * S319 — The Living Walls mural festival. 12 scaffolded mural walls on the
 * avenue sidewalks (x -287..148, z = +/-12.5; walls that would sit in a cross
 * road at x = -82, 0, 82 or 164 are offset into the block, so scaffolds, paint
 * carts and colliders stay off the asphalt): 4 artists painting slow loops
 * on each scaffold, 2 crowd peds applauding in front, paint sections as one
 * InstancedMesh. Press E at a scaffold for a 4-minute mural shift: paint 6
 * sections in order, A/D picks the colour, hold E for 2 s (wrong colour
 * resets the section). Finishing pays 150-300 dollars. Press E at a paint
 * cart for a 5 dollar brush that restores 10 HP. Completed murals persist
 * in localStorage `havocbay-murals` for one in-game day. Open 10:00-21:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const Y0 = 0.18;
const WALL_X = [-287, -230, -205, -133, -123, /* -246 and -164 stood in the side streets */ -66, -41, 16, 41, 100, 123, 148];
const WALL_N = WALL_X.length;
const COLOURS = [0xff3b5c, 0xffa31a, 0x19c8ff, 0xb45cff, 0x35e08a, 0xffd23e];
const COL_NAMES = ['RED', 'ORANGE', 'TEAL', 'VIOLET', 'GREEN', 'GOLD'];
const SHIFT_TIME = 240;
const KEY = 'havocbay-murals';

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function pedGeo(shirt: number, pants: number, skin: number): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.42, 0.85, 0.26), pants, 0, 0.43, 0);
  part(p, new THREE.BoxGeometry(0.52, 0.75, 0.3), shirt, 0, 1.22, 0);
  part(p, new THREE.SphereGeometry(0.19, 9, 7), skin, 0, 1.82, 0);
  part(p, new THREE.BoxGeometry(0.4, 0.12, 0.4), shirt, 0, 1.98, 0);
  for (const s of [-1, 1]) part(p, new THREE.BoxGeometry(0.12, 0.7, 0.12), shirt, s * 0.33, 1.22, 0);
  return mergeGeometries(p, false)!;
}
interface Wall { x: number; z: number; side: number; done: boolean; }

export class MuralFestival implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  readonly position = new THREE.Vector3(0, 3, 0);
  private walls: Wall[] = [];
  private kit!: THREE.Mesh;
  private sections!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh; // 48 artists + 24 crowd
  private hint: HTMLDivElement;
  private visible = false;
  private announced = false;
  private painting = -1;
  private paintSec = 0;
  private paintPick = 0;
  private hold = 0;
  private shiftLeft = 0;
  private day = 0;
  private lastTod = -1;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1);
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).murals = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.loadDone();
    for (let i = 0; i < WALL_N; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      // Wall 2 (-205) set back into the block: z 26 keeps its scaffold, cart and
      // crowd at least 12 m from the z = 0 road line (was 12.5, cart at 10.4).
      const z = i === 2 ? 26 : side * 12.5;
      this.walls.push({ x: WALL_X[i], z, side, done: this.doneSet.has(i) });
    }
    this.buildKit();
    this.buildSections();
    this.buildPeople();
  }

  debug() {
    let done = 0;
    for (const w of this.walls) if (w.done) done++;
    return { active: this.isOpen(), visible: this.visible, walls: WALL_N, done, painting: this.painting, section: this.paintSec, pick: COL_NAMES[this.paintPick] ?? '?', tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private get doneSet(): Set<number> {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (raw && raw.day === this.day && Array.isArray(raw.done)) return new Set(raw.done as number[]);
    } catch { /* private mode */ }
    return new Set();
  }
  private loadDone() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (raw && typeof raw.day === 'number') this.day = raw.day;
    } catch { /* private mode */ }
  }
  private saveDone() {
    const done: number[] = [];
    this.walls.forEach((w, i) => { if (w.done) done.push(i); });
    try { localStorage.setItem(KEY, JSON.stringify({ day: this.day, done })); } catch { /* ignore */ }
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 21; }
  private target(wall: number, sec: number) { return (wall * 7 + sec * 3 + 1) % COLOURS.length; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < WALL_N; i++) {
      const w = this.walls[i];
      const brick = [0x9a6a52, 0x8a8f99, 0xb59a72, 0x7a6a8a][i % 4];
      // mural backing wall, facing the road (side = sign of z)
      part(parts, new THREE.BoxGeometry(8.4, 3.4, 0.25), brick, w.x, Y0 + 1.7, w.z);
      part(parts, new THREE.BoxGeometry(8.8, 0.22, 0.35), 0x5a4a3a, w.x, Y0 + 3.45, w.z);
      part(parts, new THREE.BoxGeometry(8.8, 0.18, 0.35), 0x5a4a3a, w.x, Y0 + 0.09, w.z);
      part(parts, new THREE.BoxGeometry(1.9, 0.5, 0.08), 0xffd23e, w.x, Y0 + 3.1, w.z - w.side * 0.2, w.side > 0 ? Math.PI : 0);
      // scaffold: 4 poles, 2 platforms, braces, in front of the wall (toward road)
      const fz = w.z - w.side * 0.85;
      for (const dx of [-3.6, -1.2, 1.2, 3.6]) for (const dz of [-0.32, 0.32])
        part(parts, new THREE.CylinderGeometry(0.05, 0.05, 3.0, 6), 0xc8ccd4, w.x + dx, Y0 + 1.5, fz + dz * w.side);
      for (const py of [1.15, 2.15]) {
        part(parts, new THREE.BoxGeometry(7.9, 0.09, 1.0), 0x9a7a4a, w.x, Y0 + py, fz);
        part(parts, new THREE.BoxGeometry(7.9, 0.07, 0.06), 0x6a6a72, w.x, Y0 + py - 0.16, fz - w.side * 0.45);
      }
      part(parts, new THREE.BoxGeometry(7.6, 0.08, 0.08), 0xc8ccd4, w.x, Y0 + 2.95, fz, 0, 0, 0.5);
      part(parts, new THREE.BoxGeometry(7.6, 0.08, 0.08), 0xc8ccd4, w.x, Y0 + 2.95, fz, 0, 0, -0.5);
      // paint cart toward the road
      const cz = w.z - w.side * 2.1;
      part(parts, new THREE.BoxGeometry(1.2, 0.55, 0.7), 0x2ec4ff, w.x + 3.1, Y0 + 0.42, cz);
      part(parts, new THREE.BoxGeometry(1.3, 0.08, 0.8), 0x9a7a4a, w.x + 3.1, Y0 + 0.74, cz);
      for (const k of [0, 1, 2]) part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.16, 8), COLOURS[(i + k) % 6], w.x + 2.8 + k * 0.3, Y0 + 0.86, cz, Math.PI / 2);
      for (const dx of [-0.45, 0.45]) for (const dz of [-0.25, 0.25])
        part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.08, 8), 0x2a2a32, w.x + 3.1 + dx, Y0 + 0.14, cz + dz, Math.PI / 2);
      // floodlight (PropKit, added below the merged kit)
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(4.0, 1.5, 0.5).setTranslation(w.x, Y0 + 1.5, fz).setFriction(0.9));
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.65, 0.45, 0.4).setTranslation(w.x + 3.1, Y0 + 0.45, cz).setFriction(0.9));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    this.kit.name = 'mural-festival-kit';
    this.kit.frustumCulled = false;
    this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
    for (const w of this.walls) props.add(this.kit, 'floodlight', { x: w.x - 3.9, y: Y0, z: w.z - w.side * 2.1, scale: 0.68 });
  }

  private buildSections() {
    const geo = new THREE.BoxGeometry(1.3, 3.2, 0.08);
    this.sections = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.7 }), WALL_N * 6);
    this.sections.name = 'mural-paint-sections';
    this.sections.frustumCulled = false;
    this.sections.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let idx = 0;
    for (let i = 0; i < WALL_N; i++) {
      const w = this.walls[i];
      for (let s = 0; s < 6; s++, idx++) {
        const x = w.x - 3.9 + s * 1.35;
        this.mat.compose(this.pos.set(x, Y0 + 1.7, w.z - w.side * 0.16), this.quat.identity(), this.scl);
        this.sections.setMatrixAt(idx, this.mat);
        this.tmpCol.setHex(w.done ? COLOURS[this.target(i, s)] : 0xd8d4cc);
        if (!w.done) this.tmpCol.offsetHSL(0, 0, ((s * 7 + i) % 3 - 1) * 0.03);
        this.sections.setColorAt(idx, this.tmpCol);
      }
    }
    if (this.sections.instanceColor) this.sections.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.sections);
  }

  private buildPeople() {
    const shirts = [0xff3b5c, 0x19c8ff, 0xffd23e, 0x35e08a, 0xb45cff, 0xffa31a];
    const pants = [0x2b2f42, 0x4a3220, 0x333333];
    const geo = pedGeo(shirts[0], pants[0], 0xe8b88a);
    this.people = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }), WALL_N * 6);
    this.people.name = 'mural-festival-people';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let n = 0; n < WALL_N * 6; n++) {
      this.tmpCol.setHex(shirts[n % shirts.length]);
      this.people.setColorAt(n, this.tmpCol);
      this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl.set(0, 0, 0));
      this.people.setMatrixAt(n, this.mat);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.people, yaw: Math.PI, act: (i) => (i % 6 < 4 ? 'work' : 'stand') }); // four paint, two watch
  }

  private nearestWall(): { wi: number; d: number } {
    const p = this.game.player.position;
    let wi = -1, d = 1e9;
    for (let i = 0; i < WALL_N; i++) {
      const dd = Math.hypot(p.x - this.walls[i].x, p.z - this.walls[i].z);
      if (dd < d) { d = dd; wi = i; }
    }
    return { wi, d };
  }

  private setSectionColour(wi: number, sec: number, hex: number) {
    this.tmpCol.setHex(hex);
    this.sections.setColorAt(wi * 6 + sec, this.tmpCol);
    if (this.sections.instanceColor) this.sections.instanceColor.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod >= 0 && tod < this.lastTod) {
      this.day++; this.loadDone();
      const fresh = this.doneSet;
      for (let i = 0; i < WALL_N; i++) this.walls[i].done = fresh.has(i);
      for (let i = 0; i < WALL_N; i++) for (let s = 0; s < 6; s++) this.setSectionColour(i, s, this.walls[i].done ? COLOURS[this.target(i, s)] : 0xd8d4cc);
      this.painting = -1; this.hold = 0;
    }
    this.lastTod = tod;
    const { wi: nearWi, d: nearD } = this.nearestWall();
    const near = nearD < MAX_DIST;
    this.visible = near;
    this.kit.visible = this.sections.visible = this.people.visible = near;
    if (!near) { this.hint.style.opacity = '0'; return; }
    const open = this.isOpen();
    const p = this.game.player.position;
    this.position.set(p.x, 3, p.z);

    // artists on scaffolds + crowd applauding in front
    const t = this.game.time;
    for (let i = 0; i < WALL_N; i++) {
      const w = this.walls[i];
      const fz = w.z - w.side * 0.85;
      for (let a = 0; a < 4; a++) {
        const idx = i * 6 + a;
        const bob = Math.abs(Math.sin(t * 2.2 + i * 1.3 + a * 1.7)) * 0.09;
        this.euler.set(0, w.side > 0 ? Math.PI : 0, 0, 'YXZ');
        this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(w.x - 3.0 + a * 2.0, Y0 + 2.2 + bob, fz), this.quat, this.scl.set(1, 1, 1));
        this.people.setMatrixAt(idx, this.mat);
      }
      for (let c = 0; c < 2; c++) {
        const idx = i * 6 + 4 + c;
        const bounce = open ? Math.abs(Math.sin(t * 4.5 + i + c * 2)) * 0.12 : 0;
        const cz = w.z - w.side * 3.1;
        this.euler.set(0, w.side > 0 ? Math.PI : 0, 0, 'YXZ');
        this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(w.x - 1.6 + c * 3.2, Y0 + bounce, cz), this.quat, this.scl.set(1, 1, 1));
        this.people.setMatrixAt(idx, this.mat);
      }
    }
    this.people.instanceMatrix.needsUpdate = true;

    let text = '';
    if (this.painting >= 0) {
      const w = this.walls[this.painting];
      if (!open || nearD > 8 || Math.hypot(p.x - w.x, p.z - w.z) > 8) {
        this.hold = 0;
        if (!open || Math.hypot(p.x - w.x, p.z - w.z) > 8) {
          this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'You stepped away from the wall' });
          this.painting = -1;
        }
      } else {
        this.shiftLeft -= dt;
        if (this.shiftLeft <= 0) { this.painting = -1; this.hold = 0; this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `Painted ${this.paintSec}/6 sections` }); }
        else {
          if (this.game.input.pressed('KeyA')) this.paintPick = (this.paintPick + COLOURS.length - 1) % COLOURS.length;
          if (this.game.input.pressed('KeyD')) this.paintPick = (this.paintPick + 1) % COLOURS.length;
          if (this.game.input.down('KeyE')) {
            this.hold += dt;
            if (this.hold >= 2) {
              this.hold = 0;
              if (this.paintPick === this.target(this.painting, this.paintSec)) {
                this.setSectionColour(this.painting, this.paintSec, COLOURS[this.paintPick]);
                this.paintSec++;
                this.game.shake = Math.min(this.game.shake + 0.04, 0.1);
                if (this.paintSec >= 6) {
                  this.walls[this.painting].done = true; this.saveDone();
                  const pay = 150 + Math.floor(Math.random() * 151);
                  this.game.bus.emit('cash', { amount: pay, reason: 'mural shift' });
                  this.game.bus.emit('toast', { big: 'MURAL COMPLETE', small: `Painted in bright colours: +${pay} dollars` });
                  this.painting = -1;
                }
              } else {
                this.game.bus.emit('toast', { big: 'WRONG COLOUR', small: `That section needs ${COL_NAMES[this.target(this.painting, this.paintSec)]} — pick again` });
              }
            }
          } else this.hold = Math.max(0, this.hold - dt * 3);
          if (this.painting >= 0) {
            const bar = Math.round((this.hold / 2) * 10);
            text = `MURAL ${this.paintSec + 1}/6 - A/D: ${COL_NAMES[this.paintPick]} (need ${COL_NAMES[this.target(this.painting, this.paintSec)]}) - HOLD E ${'▓'.repeat(bar)}${'░'.repeat(10 - bar)} - ${Math.ceil(this.shiftLeft)}s left`;
          }
        }
      }
    } else if (open && !this.game.player.vehicle && nearD < 5) {
      const w = this.walls[nearWi];
      const cartD = Math.hypot(p.x - (w.x + 3.1), p.z - (w.z - w.side * 2.1));
      if (cartD < 3.2) text = 'E — Buy a brush · 5 dollars, +10 HP';
      else if (w.done) text = 'This mural is finished — paint another wall';
      else text = 'E — Start a 4-minute mural shift · paint 6 sections in order';
      if (this.game.input.pressed('KeyE')) {
        if (cartD < 3.2) {
          if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A brush costs 5 dollars' });
          else {
            this.game.bus.emit('cash', { amount: -5, reason: 'mural brush' });
            this.game.player.health = Math.min(100, this.game.player.health + 10);
            this.game.bus.emit('toast', { big: 'FRESH BRUSH', small: '+10 HP — bright paint, brighter day' });
          }
        } else if (!w.done) {
          this.painting = nearWi; this.paintSec = 0; this.paintPick = 0; this.hold = 0; this.shiftLeft = SHIFT_TIME;
          this.game.bus.emit('toast', { big: 'MURAL SHIFT', small: `Paint 6 sections in order — A/D picks the colour, hold E for 2 s` });
        }
      }
    } else if (!open && nearD < 5 && this.game.player.cash >= 0) {
      text = 'Living Walls · open 10:00-21:00 (floodlit at night)';
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
