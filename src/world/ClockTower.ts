/**
 * S2754 — Clock Tower. A 42 m stone tower in the downtown plaza, centre (68, -100).
 * The gear IS the clock: a gold sweep hand on a dial over the door points at
 * one of six ground cranks for 4.5 s at a time. Only the crank under the sweep
 * winds — its gear spins (gear room + big bronze wheel on the front) and the
 * shift counts. Wind all 6 in 90 s for 150-300 dollars. Bell once per in-game
 * hour for 20 dollars (climb the stair), souvenir at the base. The sweep and
 * the gear check advance on a 1 Hz tick, only while a shift runs.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { canvasTex } from './Materials';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const TX = 68, TZ = -100;
const SHAFT_H = 42;
const GEAR_RISE = 21, BELL_RISE = 31, CLOCK_RISE = 35;
const NAMES = ['crank', 'pinion', 'escapement', 'crank', 'pinion', 'escapement'];
const SHIFT_T = 90, DWELL = 4.5;
const STONE = 0x8d8574, STONE_D = 0x6e675a, STONE_L = 0xa89e88, BRONZE = 0xc99a3f, BRONZE_D = 0x8a6a28;
const WOOD = 0x7a5a34, WOOD_D = 0x4e3820, IRON = 0x2e3238, CREAM = 0xe8dfc8, AMBER = 0xffc95a, ROOF = 0x3d5a72;
const MAX_DIST = 600, NEAR = 300;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], r1: number, r2: number, h: number, x: number, y: number, z: number, hex: number, seg = 14, open = false) {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg, 1, open);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function sph(parts: THREE.BufferGeometry[], r: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class ClockTower implements System {
  static anchor = { x: TX, z: TZ, r: 60 };
  private root = new THREE.Group();
  private gears!: THREE.InstancedMesh;
  private faces!: THREE.InstancedMesh;
  private faceCanvas = document.createElement('canvas');
  private faceCtx: CanvasRenderingContext2D | null = null;
  private faceTex!: THREE.CanvasTexture;
  private bell!: THREE.Mesh;
  private wheel!: THREE.Mesh;
  private hand!: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 0.18; private y0 = 0.3; private gearY = 0; private bellY = 0;
  private winding = false; private done = 0; private left = 0; private target = 0;
  private tickAcc = 0; private tickCount = 0; private lastTarget = -1;
  private handAngle = 0;
  private gearPhase = [0, 0, 0, 0, 0, 0]; private gearSpin = [0, 0, 0, 0, 0, 0];
  private wheelSpin = 0.08;
  private ringT = 0; private lastChimeHour = -1; private chimedCount = 0;
  private souvenirCd = 0; private clockTimer = 0;
  private dummy = new THREE.Object3D();
  private myGeos: THREE.BufferGeometry[] = [];
  private cols: RAPIER.Collider[] = [];
  private rings: InstHandle[] = []; private orbs: InstHandle[] = [];
  private peds: CharacterModel[] = [];
  private taxi: Vehicle | null = null;
  private disposed = false;
  private blip: Blip = { x: TX, z: TZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).clockTower = this;
    this.root.name = 'clock-tower';
    this.game.gfx.scene.add(this.root);
    try { const y = this.game.city.heightAt(TX, TZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat pad fallback */ }
    this.y0 = this.gy + 0.12; this.gearY = this.y0 + GEAR_RISE; this.bellY = this.y0 + BELL_RISE;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.buildStatic();
    this.buildGears(); this.buildFaces(); this.buildBell(); this.buildFront(); this.buildCranks();
    this.spawnPeds(); this.spawnTaxi();
  }

  busy() { return this.winding; }
  debug() {
    return { active: this.winding || this.ringT > 0, visible: this.root.visible, winding: this.winding, done: this.done, target: this.target, chimed: this.chimedCount, ring: +this.ringT.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw = 0) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(x, y + hy, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.9));
    this.cols.push(c);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildStatic() {
    const p: THREE.BufferGeometry[] = [];
    const gy = this.gy, y0 = this.y0;
    cyl(p, 6.2, 6.2, 0.12, TX, gy + 0.06, TZ, STONE_D, 20);
    cyl(p, 5.2, 5.6, 1.1, TX, gy + 0.55, TZ, STONE, 20);
    box(p, 2.6, 2.6, 1.0, TX, gy + 1.3, TZ + 5.1, STONE_D);
    box(p, 0.5, 2.6, 1.0, TX - 1.15, gy + 1.3, TZ + 5.1, STONE_D);
    box(p, 0.5, 2.6, 1.0, TX + 1.15, gy + 1.3, TZ + 5.1, STONE_D);
    box(p, 2.6, 0.4, 1.0, TX, gy + 2.8, TZ + 5.1, STONE);
    box(p, 0.9, 1.3, 0.5, TX - 2.2, gy + 0.65, TZ + 5.1, WOOD_D);
    box(p, 1.1, 0.08, 0.6, TX - 2.2, gy + 1.35, TZ + 5.1, WOOD);
    sph(p, 0.16, TX - 2.2, gy + 1.55, TZ + 5.1, AMBER);
    cyl(p, 3.6, 4.4, SHAFT_H, TX, y0 + SHAFT_H / 2, TZ, STONE, 20, true);
    for (let y = 8; y < SHAFT_H - 2; y += 8) cyl(p, 4.55, 4.55, 0.5, TX, y0 + y, TZ, STONE_D, 20);
    for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      box(p, 0.8, SHAFT_H * 0.55, 0.8, TX + Math.cos(a) * 4.5, y0 + SHAFT_H * 0.28, TZ + Math.sin(a) * 4.5, STONE_L);
    }
    cyl(p, 0.38, 0.38, BELL_RISE + 1.5, TX, y0 + (BELL_RISE + 1.5) / 2, TZ, IRON, 10);
    const nSteps = Math.ceil(BELL_RISE / 0.25);
    const rise = BELL_RISE / nSteps, stepAngle = Math.PI / 6;
    for (let s = 0; s < nSteps; s++) {
      const a = Math.PI / 2 + s * stepAngle;
      const x = TX + Math.cos(a) * 1.85, z = TZ + Math.sin(a) * 1.85, y = y0 + rise * (s + 1);
      const g = new THREE.BoxGeometry(1.05, 0.09, 1.15);
      g.rotateY(Math.PI / 2 - a); g.translate(x, y - 0.045, z);
      p.push(tint(flat(g), s % 2 ? WOOD : WOOD_D));
      if (s % 12 === 0) {
        const px = TX + Math.cos(a) * 2.55, pz = TZ + Math.sin(a) * 2.55;
        cyl(p, 0.05, 0.05, 1.0, px, y + 0.45, pz, IRON, 6);
      }
    }
    cyl(p, 3.6, 3.6, 0.12, TX, this.gearY - 0.06, TZ, STONE_D, 20);
    cyl(p, 3.6, 3.6, 0.12, TX, this.bellY - 0.06, TZ, STONE_D, 20);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.26, gx = TX + Math.cos(a) * 2.3, gz = TZ + Math.sin(a) * 2.3;
      cyl(p, 0.22, 0.3, 0.35, gx, this.gearY + 0.17, gz, IRON, 8);
      box(p, 0.7, 0.9, 0.4, gx + Math.cos(a) * 0.8, this.gearY + 0.45, gz + Math.sin(a) * 0.8, WOOD_D);
    }
    box(p, 1.6, 1.0, 0.6, TX - 2.6, this.gearY, TZ - 2.2, WOOD_D);
    box(p, 0.4, 0.3, 0.4, TX - 2.6, this.gearY + 1.05, TZ - 2.2, BRONZE);
    box(p, 5.4, 0.35, 0.35, TX, this.bellY + 3.9, TZ, WOOD_D);
    box(p, 0.35, 3.9, 0.35, TX - 2.6, this.bellY + 1.95, TZ, WOOD_D);
    box(p, 0.35, 3.9, 0.35, TX + 2.6, this.bellY + 1.95, TZ, WOOD_D);
    box(p, 0.06, 3.0, 0.06, TX, this.bellY + 2.3, TZ, IRON);
    const cone = new THREE.ConeGeometry(5.4, 5.0, 20);
    cone.translate(TX, y0 + SHAFT_H + 2.5, TZ); p.push(tint(flat(cone), ROOF));
    cyl(p, 0.12, 0.12, 1.6, TX, y0 + SHAFT_H + 5.2, TZ, BRONZE, 6);
    sph(p, 0.3, TX, y0 + SHAFT_H + 6.0, TZ, BRONZE);
    box(p, 1.8, 0.08, 0.08, TX, y0 + SHAFT_H + 5.6, TZ, IRON);
    const geo = mergeGeometries(p, false);
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08, side: THREE.DoubleSide }));
    mesh.name = 'clock-tower-static'; mesh.castShadow = true; mesh.receiveShadow = true;
    this.root.add(mesh);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      if (Math.abs(Math.cos(a)) < 0.4 && Math.sin(a) > 0.7) continue;
      this.solid(TX + Math.cos(a) * 3.9, y0, TZ + Math.sin(a) * 3.9, 1.55, SHAFT_H / 2, 0.15, Math.PI / 2 - a);
    }
    this.solid(TX, y0, TZ, 0.4, (BELL_RISE + 1.5) / 2, 0.4);
    for (let s = 0; s < nSteps; s++) {
      const a = Math.PI / 2 + s * stepAngle;
      this.solid(TX + Math.cos(a) * 1.85, y0 + rise * (s + 1) - 0.06, TZ + Math.sin(a) * 1.85, 0.55, 0.06, 0.6, Math.PI / 2 - a);
    }
    this.solid(TX, this.gearY - 0.06, TZ, 3.6, 0.06, 3.6);
    this.solid(TX, this.bellY - 0.06, TZ, 3.6, 0.06, 3.6);
    this.solid(TX - 2.2, gy, TZ + 5.1, 0.45, 0.65, 0.25);
    // Front dressing: CROWN neon over the door, sign, lamps, floodlight, benches, crates, barrels.
    props.add(this.root, 'neon', { x: TX, y: gy + 5.4, z: TZ + 5.75, text: 'CROWN', color: 0xffc95a });
    props.add(this.root, 'sign', { x: TX, y: gy + 3.6, z: TZ + 5.7, text: 'CLOCK TOWER\nWIND ME', color: 0xffc95a });
    props.add(this.root, 'lamp', { x: TX - 8.5, z: TZ - 8, color: 0xffd98a });
    props.add(this.root, 'lamp', { x: TX + 4, z: TZ - 8, color: 0xffd98a });
    props.add(this.root, 'floodlight', { x: TX - 9.5, z: TZ - 4.5, rotY: 0.6, color: 0xfff0c0 });
    props.add(this.root, 'bench', { x: TX - 4.6, z: TZ + 9.2, rotY: Math.PI });
    props.add(this.root, 'bench', { x: TX - 9.5, z: TZ + 9.2, rotY: Math.PI });
    props.add(this.root, 'crates', { x: TX - 7, z: TZ + 6, rotY: 0.3 });
    props.add(this.root, 'barrels', { x: TX - 10, z: TZ + 10, rotY: -0.2 });
  }

  private buildGears() {
    const p: THREE.BufferGeometry[] = [];
    const disc = new THREE.CylinderGeometry(0.72, 0.72, 0.18, 18); disc.translate(0, 0.5, 0); p.push(tint(flat(disc), BRONZE));
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const t = new THREE.BoxGeometry(0.24, 0.18, 0.3);
      t.translate(Math.cos(a) * 0.84, 0.5, Math.sin(a) * 0.84); t.rotateY(-a);
      p.push(tint(flat(t), BRONZE_D));
    }
    const hub = new THREE.CylinderGeometry(0.2, 0.2, 0.4, 10); hub.translate(0, 0.5, 0); p.push(tint(flat(hub), IRON));
    const geo = mergeGeometries(p, false); if (!geo) return;
    this.myGeos.push(geo);
    this.gears = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.85 }), 6);
    this.gears.name = 'clock-tower-gears'; this.gears.frustumCulled = false;
    this.gears.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.gears);
    for (let i = 0; i < 6; i++) { // warm gear-room lamps (emissive orbs, no real lights)
      const a = (i / 6) * Math.PI * 2 + 0.26;
      this.orbs.push(inst.add('orb', { x: TX + Math.cos(a) * 2.3, y: this.gearY + 1.25, z: TZ + Math.sin(a) * 2.3, scale: 0.14, color: 0xffc95a, owner: this.root }));
    }
    for (const [dx, dz] of [[-2.8, 2.4], [2.8, 2.4], [-2.8, -2.4], [2.8, -2.4]] as const)
      this.orbs.push(inst.add('orb', { x: TX + dx, y: this.bellY + 2.2, z: TZ + dz, scale: 0.14, color: 0xffc95a, owner: this.root }));
  }

  private buildFaces() {
    this.faceCanvas.width = 256; this.faceCanvas.height = 256;
    this.faceCtx = this.faceCanvas.getContext('2d');
    this.faceTex = new THREE.CanvasTexture(this.faceCanvas);
    this.faceTex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(3.4, 3.4); this.myGeos.push(geo);
    this.faces = new THREE.InstancedMesh(geo, mats.basic({ map: this.faceTex, toneMapped: false }), 4);
    this.faces.name = 'clock-tower-faces'; this.faces.frustumCulled = false;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      this.dummy.position.set(TX + Math.cos(a) * 4.18, this.y0 + CLOCK_RISE, TZ + Math.sin(a) * 4.18);
      this.dummy.rotation.set(0, Math.PI / 2 - a, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.faces.setMatrixAt(i, this.dummy.matrix);
    }
    this.root.add(this.faces);
    this.drawClock();
  }

  private drawClock() {
    const g = this.faceCtx; if (!g) return;
    const tod = this.game.gfx.timeOfDay, night = this.game.gfx.night > 0.3;
    g.clearRect(0, 0, 256, 256);
    g.beginPath(); g.arc(128, 128, 124, 0, Math.PI * 2); g.fillStyle = night ? '#fff6d8' : '#f4ecd4'; g.fill();
    g.lineWidth = 10; g.strokeStyle = night ? '#ffd23f' : '#8a6a28'; g.stroke();
    g.fillStyle = '#1d3350'; g.font = 'bold 20px Rajdhani, sans-serif'; g.textAlign = 'center';
    g.fillText('HAVOC BAY', 128, 66);
    for (let h = 0; h < 12; h++) {
      const a = (h / 12) * Math.PI * 2, big = h % 3 === 0;
      g.beginPath();
      g.moveTo(128 + Math.sin(a) * (big ? 96 : 104), 128 - Math.cos(a) * (big ? 96 : 104));
      g.lineTo(128 + Math.sin(a) * 116, 128 - Math.cos(a) * 116);
      g.lineWidth = big ? 7 : 3; g.strokeStyle = '#1d3350'; g.stroke();
      if (big) g.fillText(String(h === 0 ? 12 : h), 128 + Math.sin(a) * 80, 128 - Math.cos(a) * 80 + 7);
    }
    const minute = (tod % 1) * Math.PI * 2, hour = ((tod % 12) / 12) * Math.PI * 2 + minute / 12;
    const hand = (a: number, len: number, w: number) => {
      g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.sin(a) * len, 128 - Math.cos(a) * len);
      g.lineWidth = w; g.lineCap = 'round'; g.strokeStyle = '#c8262c'; g.stroke();
    };
    hand(hour, 62, 9); hand(minute, 92, 5);
    g.beginPath(); g.arc(128, 128, 8, 0, Math.PI * 2); g.fillStyle = '#1d3350'; g.fill();
    this.faceTex.needsUpdate = true;
  }

  private buildBell() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.CylinderGeometry(0.65, 1.1, 2.0, 14); body.translate(0, -1.1, 0); parts.push(tint(flat(body), BRONZE));
    const lip = new THREE.TorusGeometry(1.08, 0.1, 8, 18).rotateX(Math.PI / 2); lip.translate(0, -2.1, 0); parts.push(tint(flat(lip), BRONZE_D));
    const cap = new THREE.SphereGeometry(0.32, 10, 8); cap.translate(0, -0.05, 0); parts.push(tint(flat(cap), BRONZE_D));
    const geo = mergeGeometries(parts, false); if (!geo) return;
    this.myGeos.push(geo);
    this.bell = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.3, metalness: 0.9 }));
    this.bell.name = 'clock-tower-bell';
    this.bell.position.set(TX, this.bellY + 3.85, TZ);
    this.root.add(this.bell);
  }

  /** Front dial (ticks) + gold sweep hand + big bronze wheel that turns when a crank is wound. */
  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    cyl(p, 1.55, 1.55, 0.18, TX, this.gy + 8.2, TZ + 4.3, BRONZE_D, 20);
    cyl(p, 1.32, 1.32, 0.22, TX, this.gy + 8.2, TZ + 4.32, CREAM, 20);
    for (let i = 0; i < 6; i++) {
      const a = -i * (Math.PI / 3);
      box(p, 0.12, 0.3, 0.06, TX + Math.sin(a) * 1.15, this.gy + 8.2 + Math.cos(a) * 1.15, TZ + 4.46, BRONZE_D);
    }
    cyl(p, 0.22, 0.22, 0.3, TX, this.gy + 8.2, TZ + 4.4, IRON, 10);
    const dial = mergeGeometries(p, false);
    if (dial) { this.myGeos.push(dial); const m = new THREE.Mesh(dial, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 })); m.name = 'clock-tower-dial'; this.root.add(m); }
    const hp: THREE.BufferGeometry[] = [];
    const arm = new THREE.BoxGeometry(0.16, 1.05, 0.06); arm.translate(0, 0.45, 0); hp.push(tint(flat(arm), AMBER));
    const tip = new THREE.ConeGeometry(0.16, 0.34, 8); tip.translate(0, 1.12, 0); hp.push(tint(flat(tip), AMBER));
    const hgeo = mergeGeometries(hp, false);
    if (hgeo) {
      this.myGeos.push(hgeo);
      this.hand = new THREE.Mesh(hgeo, mats.basic({ vertexColors: true }));
      this.hand.position.set(TX, this.gy + 8.2, TZ + 4.48); this.hand.name = 'clock-tower-sweep';
      this.root.add(this.hand);
    }
    const wp: THREE.BufferGeometry[] = [];
    const disc = new THREE.CylinderGeometry(1.5, 1.5, 0.22, 20); disc.rotateX(Math.PI / 2); wp.push(tint(flat(disc), BRONZE));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const t = new THREE.BoxGeometry(0.22, 0.22, 0.3);
      t.translate(Math.cos(a) * 1.68, Math.sin(a) * 1.68, 0); t.rotateZ(-a);
      wp.push(tint(flat(t), BRONZE_D));
    }
    const hub = new THREE.CylinderGeometry(0.3, 0.3, 0.4, 10); hub.rotateX(Math.PI / 2); wp.push(tint(flat(hub), IRON));
    const wgeo = mergeGeometries(wp, false);
    if (wgeo) {
      this.myGeos.push(wgeo);
      this.wheel = new THREE.Mesh(wgeo, mats.std({ vertexColors: true, roughness: 0.3, metalness: 0.9 }));
      this.wheel.position.set(TX, this.gy + 4.2, TZ + 4.55); this.wheel.name = 'clock-tower-wheel';
      this.root.add(this.wheel);
    }
  }

  /** Six crank posts in a row south of the tower. The sweep hand names which one is live. */
  private buildCranks() {
    const p: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const x = TX - 6 + i * 2.4, z = TZ + 7.6;
      cyl(p, 0.14, 0.18, 1.0, x, this.gy + 0.5, z, IRON, 8);
      cyl(p, 0.34, 0.4, 0.12, x, this.gy + 1.02, z, STONE_D, 10);
      const arm = new THREE.BoxGeometry(0.09, 0.09, 0.62); arm.translate(x, this.gy + 1.05, z + 0.28); p.push(tint(flat(arm), BRONZE));
      const grip = new THREE.CylinderGeometry(0.05, 0.05, 0.3, 8); grip.translate(x, this.gy + 1.05, z + 0.56); p.push(tint(flat(grip), WOOD));
      this.rings.push(inst.add('ring', { x, y: this.gy + 0.06, z, scale: 0.8, color: 0x8a8a8a, owner: this.root, visible: false }));
    }
    const geo = mergeGeometries(p, false);
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
      m.name = 'clock-tower-crancks'; m.castShadow = false; this.root.add(m);
    }
    for (let i = 0; i < 6; i++) {
      const x = TX - 6 + i * 2.4, z = TZ + 7.6;
      this.orbs.push(inst.add('orb', { x, y: this.gy + 1.55, z, scale: 0.12, color: 0x8a8a8a, owner: this.root, visible: false }));
    }
  }

  private spawnPeds() {
    const defs: [number, number, number, string][] = [
      [TX - 3.6, TZ + 6.4, Math.PI + 0.3, 'man'],
      [TX + 3.4, TZ + 6.9, -Math.PI / 2, 'woman'],
    ];
    for (let i = 0; i < defs.length; i++) {
      const [x, z, yaw, kind] = defs[i];
      const m = new CharacterModel(MODELS[kind]);
      m.applyLook(randomLook('worker', kind === 'woman', () => 0.25 + i * 0.13));
      m.object.position.set(x, this.gy, z); m.object.rotation.y = yaw;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.root.add(m.object);
      this.peds.push(m);
    }
  }

  private spawnTaxi() {
    try {
      const v = this.game.spawnVehicle('taxi', new THREE.Vector3(TX - 2, 0.9, TZ - 11), Math.PI / 2, 0xf2b21a);
      v.input.handbrake = true;
      this.taxi = v;
    } catch { this.taxi = null; }
  }

  private gearPos(i: number): [number, number] {
    const a = (i / 6) * Math.PI * 2 + 0.26;
    return [TX + Math.cos(a) * 2.3, TZ + Math.sin(a) * 2.3];
  }
  private crankPos(i: number): [number, number] { return [TX - 6 + i * 2.4, TZ + 7.6]; }

  private startWinding() {
    if (this.winding) return;
    this.winding = true; this.done = 0; this.left = SHIFT_T; this.target = 0; this.tickCount = 0; this.tickAcc = 0;
    this.handAngle = 0; this.lastTarget = -1;
    this.game.bus.emit('toast', { big: 'WINDING SHIFT', small: 'Watch the gold hand — wind the crank it points at' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(TX, 1, TZ) });
  }

  private endWinding(ok: boolean) {
    if (!this.winding) return;
    this.winding = false;
    for (const h of this.rings) h.setVisible(false);
    for (let i = 10; i < this.orbs.length; i++) this.orbs[i].setVisible(false);
    if (ok) {
      const pay = 150 + Math.floor((Math.max(0, this.left) / SHIFT_T) * 150);
      this.game.bus.emit('cash', { amount: pay, reason: 'clock tower winding shift' });
      this.game.bus.emit('toast', { big: 'TOWER WOUND!', small: `All 6 cranks wound — paid ${pay} dollars` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6, position: new THREE.Vector3(TX, 1, TZ) });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The mechanism ticks on without you — no pay' });
    }
  }

  private wind(i: number) {
    if (!this.winding || this.disposed) return;
    if (i !== this.target) {
      this.game.bus.emit('toast', { big: 'WRONG CRANK!', small: `The sweep is on crank ${this.target + 1} (${NAMES[this.target]})` });
      return;
    }
    this.done++; this.gearSpin[i] = 5; this.wheelSpin = 4;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(TX, 1, TZ) });
    if (this.done >= 6) { this.endWinding(true); return; }
    this.game.bus.emit('toast', { big: `CRANK ${this.done}/6 WOUND`, small: `Keep watching the hand — next dwell coming` });
  }

  private buySouvenir() {
    if (this.souvenirCd > 0) { this.game.bus.emit('toast', { big: 'SOUVENIR STAND', small: 'The keeper is wrapping one — wait a moment' }); return; }
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'SOUVENIR', small: 'A keepsake costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'clock tower souvenir' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.souvenirCd = 30;
    this.game.bus.emit('toast', { big: 'TOWER SOUVENIR', small: 'A brass keyring, +10 HP' });
  }

  private ringBell() {
    const h = Math.floor(this.game.gfx.timeOfDay);
    if (h === this.lastChimeHour) { this.game.bus.emit('toast', { big: 'BELL', small: 'Already chimed this hour' }); return; }
    this.lastChimeHour = h; this.chimedCount++; this.ringT = 10;
    this.game.bus.emit('cash', { amount: 20, reason: 'clock tower bell' });
    (this.game.bus as any).emit('chime', { position: { x: TX, y: this.bellY + 3.5, z: TZ }, hour: h });
    this.game.bus.emit('toast', { big: `THE BELL TOLLS ${h}:00`, small: 'Ten seconds of bronze — +20 dollars' });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - TX) * (cam.x - TX) + (cam.z - TZ) * (cam.z - TZ);
    if (camD2 > NEAR * NEAR) { this.root.visible = false; return; }
    this.root.visible = true;
    const pd = Math.hypot(p.x - TX, p.z - TZ);
    if (pd < 150) this.game.frameBlips.push(this.blip);
    if (this.souvenirCd > 0) this.souvenirCd -= d;
    if (this.ringT > 0) {
      this.ringT -= d;
      this.game.shake = Math.max(this.game.shake, 0.5 * Math.max(0, this.ringT) / 10 + 0.08);
      if (this.ringT <= 0) this.ringT = 0;
    }
    if (this.bell) this.bell.rotation.z = Math.sin(this.game.time * (this.ringT > 0 ? 9 : 1.2)) * (this.ringT > 0 ? 0.35 : 0.03);
    // Gears: idle creep, target gear runs fast while winding, wound gears burst.
    for (let i = 0; i < 6; i++) {
      const speed = (this.winding && i === this.target ? 3.2 : 0.35) + this.gearSpin[i];
      this.gearPhase[i] += speed * d;
      this.gearSpin[i] = Math.max(0, this.gearSpin[i] - d * 2.2);
    }
    if (this.gears) {
      for (let i = 0; i < 6; i++) {
        const [gx, gz] = this.gearPos(i);
        this.dummy.position.set(gx, this.gearY, gz);
        this.dummy.rotation.set(0, 0, this.gearPhase[i] * (i % 2 ? -1 : 1) * (0.7 + i * 0.08));
        this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
        this.gears.setMatrixAt(i, this.dummy.matrix);
      }
      this.gears.instanceMatrix.needsUpdate = true;
    }
    if (this.wheel) {
      this.wheelSpin = Math.max(0.08, this.wheelSpin - d * 1.2);
      this.wheel.rotation.z -= this.wheelSpin * d;
    }
    if (this.hand) {
      const want = this.target * (Math.PI / 3);
      let diff = want - this.handAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.handAngle += diff * Math.min(1, d * 6);
      this.hand.rotation.z = this.handAngle;
    }
    this.clockTimer -= d;
    if (this.clockTimer <= 0) { this.clockTimer = 0.5; this.drawClock(); }
    if (camD2 < 120 * 120) for (const m of this.peds) m.update(d);
    if (pd > MAX_DIST) { if (this.winding) this.endWinding(false); this.setHud(''); return; }

    // 1 Hz while winding: sweep dwell + timer + on-foot check.
    if (this.winding) {
      this.left -= d;
      if (this.left <= 0) { this.endWinding(false); }
      else {
        this.tickAcc += d;
        if (this.tickAcc >= 1) {
          this.tickAcc = 0;
          if (Math.floor(this.game.time / DWELL) !== Math.floor((this.game.time - 1) / DWELL) || this.tickCount === 0) {
            this.tickCount++;
            this.target = this.tickCount % 6;
          }
          if (!this.game.player.vehicle) { /* still on foot */ } else this.endWinding(false);
        }
      }
      if (this.winding && this.target !== this.lastTarget) {
        this.lastTarget = this.target;
        for (let i = 0; i < 6; i++) {
          const [x, z] = this.crankPos(i);
          this.rings[i].set(x, this.gy + 0.06, z, i === this.target ? 1.1 : 0.8);
          this.rings[i].setColor(i === this.target ? 0xffc95a : 0x555555);
          this.rings[i].setVisible(true);
          this.orbs[10 + i].setVisible(true);
          this.orbs[10 + i].setColor(i === this.target ? 0xffc95a : 0x444444);
        }
      }
      this.setHud(`WIND ${this.done}/6 — sweep on crank ${this.target + 1} (${NAMES[this.target]}) · ${Math.ceil(Math.max(0, this.left))}s`);
      if (!this.winding) return;
      if (!this.game.player.vehicle && !this.game.dead) {
        for (let i = 0; i < 6; i++) {
          const [x, z] = this.crankPos(i);
          (this.game as any).interact?.offer({ id: `clock-tower-crank-${i}`, x, y: this.gy + 1, z, r: 3, priority: 4, label: `Wind crank ${i + 1} — ${NAMES[i]}`, act: () => this.wind(i) });
        }
      }
      return;
    }
    this.setHud('');
    if (this.game.dead || this.game.player.vehicle) return;
    // Idle offers: start at the door, souvenir beside it, bell at the top.
    if (Math.hypot(p.x - TX, p.z - (TZ + 5.1)) < 4 && Math.abs(p.y - this.gy) < 2)
      (this.game as any).interact?.offer({ id: 'clock-tower-start', x: TX, y: this.gy + 1, z: TZ + 5.1, r: 4, priority: 3, label: 'Start winding shift — 90 s, 150-300 dollars', act: () => this.startWinding() });
    if (Math.hypot(p.x - (TX - 2.2), p.z - (TZ + 5.1)) < 3 && Math.abs(p.y - this.gy) < 2)
      (this.game as any).interact?.offer({ id: 'clock-tower-souvenir', x: TX - 2.2, y: this.gy + 1, z: TZ + 5.1, r: 3, priority: 3, label: 'Souvenir — 5 dollars, +10 HP', act: () => this.buySouvenir() });
    if (Math.hypot(p.x - TX, p.z - TZ) < 3.6 && Math.abs(p.y - this.gearY) < 1.8)
      (this.game as any).interact?.offer({ id: 'clock-tower-gear-start', x: TX, y: this.gearY + 1, z: TZ, r: 3.6, priority: 3, label: 'Start winding shift — 90 s, 150-300 dollars', act: () => this.startWinding() });
    if (Math.hypot(p.x - TX, p.z - TZ) < 2.3 && Math.abs(p.y - this.bellY) < 1.8)
      (this.game as any).interact?.offer({ id: 'clock-tower-bell', x: TX, y: this.bellY + 1, z: TZ, r: 2.3, priority: 3, label: 'Ring the bell — 20 dollars (once per hour)', act: () => this.ringBell() });
  }

  dispose() {
    this.disposed = true;
    this.winding = false;
    if (this.taxi && !this.taxi.destroyed && this.game.player.vehicle !== this.taxi) { try { this.game.removeVehicle(this.taxi); } catch { /* already gone */ } }
    this.taxi = null;
    for (const h of this.rings) h.remove();
    for (const h of this.orbs) h.remove();
    this.rings = []; this.orbs = [];
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.cols = [];
    this.hud?.remove();
    this.game.gfx.scene.remove(this.root);
    for (const g of this.myGeos) g.dispose();
    this.myGeos = [];
    try { this.faceTex?.dispose(); } catch { /* never built */ }
    this.peds = [];
    delete (this.game as any).clockTower;
  }
}
