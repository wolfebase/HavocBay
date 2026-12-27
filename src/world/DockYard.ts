/**
 * S36 - Rust Docks container terminal: a drivable 60 x 48 m yard at block centre (-369, 41),
 * north gate at (-369, 33). 24 stacked containers in 6 colours, 2 gantry
 * cranes, a forklift (a real truck-flat vehicle), a control cabin, painted lanes and 6 dockworkers
 * (08:00-17:00 on the yard, nights inside the cabin). Drive in under 8 km/h to unlock the yard.
 * E in the forklift starts a 10 s sway minigame - hold E to lift through 3 heights, release to
 * settle the sway in the green zone (toppling costs 25 dollars, success pays 120-300); E at the
 * cabin runs a crane cycle ship-side to rail-side for 400 dollars. Stealing the container truck
 * inside raises wanted by 1 star. Procedural kit only (CC0 GLB/texture downloads failed this pass,
 * so every piece has a procedural build - no external asset is required).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { canvasTex } from './Materials';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = 41, HW = 30, HD = 24, FY = 0.18;
const GATE = { x: CX, z: CZ - HD + 2 }; // (-369, 19) north edge; gate lane at z=33 in street terms
const CABIN = { x: CX + 22, z: CZ - 17 };
const FORKLIFT = { x: CX - 6, z: CZ + 12 };
const TRUCK = { x: CX + 12, z: CZ + 14 };
const BAY = { x: CX - 22, z: CZ + 6 }; // marked stacking bay (green outline)
const COLORS = [0xc23b2a, 0x2a6ab0, 0x3a9a4a, 0xd8a02a, 0x7a4aa0, 0x9aa0a6];
const STEEL = 0x5a6068, DARK = 0x2a2c30, RUST = 0x8a4a30, YELLOW = 0xd8b020, WHITE = 0xe8e6de;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Worker { model: CharacterModel; home: { x: number; z: number }; night: { x: number; z: number }; phase: number; }

export class DockYard implements System {
  private root = new THREE.Group();
  private staticParts: THREE.BufferGeometry[] = [];
  private glowParts: THREE.BufferGeometry[] = [];
  private markers: InstHandle[] = [];
  private staticMat = mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.7, metalness: 0.25 });
  private glowMat = mats.basic({ color: 0xffffff, vertexColors: true });
  private craneTrolleys: THREE.Group[] = [];
  private craneLoad!: THREE.Mesh; // dedicated container moved by a crane cycle
  private workers: Worker[] = [];
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pBar = document.createElement('div');
  private pFill = document.createElement('div');
  private pMark = document.createElement('div');
  private pZone = document.createElement('div');
  private unlocked = false;
  private loads = 0;
  private mode: 'none' | 'forklift' | 'crane' = 'none';
  private t = 0; private sway = 0; private height = 0; private liftLevel = 0;
  private cranePhase = 0; private craneFrom = new THREE.Vector3(); private craneTo = new THREE.Vector3();
  private forklift: any = null; private truck: any = null;
  private stealFlag = false;
  private visible = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).dockYard = this;
    this.root.name = 'dock-yard';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(14,12,10,.92);border:1px solid #d8b020;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,176,32,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#2a2018;border:1px solid #d8b020;border-radius:8px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#d8b020,#ffd76a)';
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    this.pZone.style.cssText = 'position:absolute;top:0;bottom:0;background:rgba(60,220,90,.35);border-left:1px solid #3cdc5a;border-right:1px solid #3cdc5a';
    this.pBar.append(this.pZone, this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildYard();
    this.buildContainers();
    this.buildCranes();
    this.flushStatic();
    this.buildWorkers();
    this.forklift = game.spawnVehicle('truck-flat', new THREE.Vector3(FORKLIFT.x, 0.9, FORKLIFT.z), Math.PI / 2, 0xd8b020);
    this.truck = game.spawnVehicle('truck', new THREE.Vector3(TRUCK.x, 0.9, TRUCK.z), 0, 0x4a5a68);
    (this.forklift as any).input.handbrake = true; (this.truck as any).input.handbrake = true;
    game.bus.on('playerEnterVehicle', (e) => {
      if (e.vehicle === this.truck && !this.stealFlag) {
        this.stealFlag = true;
        game.bus.emit('crime', { kind: 'dock-truck-theft', heat: 100, position: game.player.position.clone() });
        game.bus.emit('toast', { big: 'CONTAINER TRUCK STOLEN', small: 'The yard crew called it in: +1 star' });
      }
      if (e.vehicle === this.truck) setTimeout(() => { this.stealFlag = false; }, 2000);
    });
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.mode !== 'none' || this.unlocked, visible: this.visible, unlocked: this.unlocked,
      loads: this.loads, workers: this.workers.length, mode: this.mode, height: this.liftLevel,
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private tinted(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const ng = g.index ? g.toNonIndexed() : g;
    const n = ng.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return ng;
  }
  private addPart(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
    const g = this.tinted(geo, hex); g.translate(x, y, z); list.push(g);
  }
  private addBox(list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number) {
    this.addPart(list, new THREE.BoxGeometry(w, h, d), hex, x, y, z);
  }
  private addBoxBottom(list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number) {
    this.addBox(list, x, y + h / 2, z, w, h, d, hex);
  }
  private addCyl(list: THREE.BufferGeometry[], x: number, yBottom: number, z: number, r: number, h: number, hex: number, segs = 10) {
    this.addPart(list, new THREE.CylinderGeometry(r, r, h, segs), hex, x, yBottom + h / 2, z);
  }
  private flushParts(list: THREE.BufferGeometry[], mat: THREE.Material, name: string, cast: boolean): THREE.Mesh | null {
    if (!list.length) return null;
    const geo = mergeGeometries(list, false); list.forEach((p) => p.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.castShadow = cast; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return mesh;
  }
  private flushStatic() {
    const m = this.flushParts(this.staticParts, this.staticMat, 'dock-yard-static', true); if (m) this.root.add(m);
    const g = this.flushParts(this.glowParts, this.glowMat, 'dock-yard-glow', false); if (g) this.root.add(g);
  }
  private marker(kind: 'orb' | 'ring', x: number, y: number, z: number, scale: number, color: number) {
    const h = inst.add(kind, { x, y, z, scale, color, owner: this.root }); this.markers.push(h); return h;
  }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));
  }
  private inYard(x: number, z: number) { return Math.abs(x - CX) < HW && Math.abs(z - CZ) < HD; }

  private buildYard() {
    const S = this.staticParts, G = this.glowParts;
    this.addBoxBottom(S, CX, 0, CZ, HW * 2, 0.2, HD * 2, 0x7a766e);
    for (let i = -2; i <= 2; i++) this.addBox(S, CX + i * 12, 0.23, CZ, 10.4, 0.02, 44, 0x4a4c4e);
    for (let i = 0; i < 6; i++) this.addBox(S, CX - 26 + i * 10.4, 0.24, CZ + 18.5, 0.25, 0.03, 44, YELLOW);
    for (let i = 0; i < 4; i++) this.addBox(S, CX - 22.5 + i * 15, 0.24, CZ - 18.5, 15, 0.03, 0.25, WHITE);
    for (let i = 0; i < 8; i++) this.addBox(S, CX - 28 + i * 8, 0.24, CZ + 22, 6, 0.03, 0.3, 0x3a5a8a);
    for (const [dx, dz, w, d] of [[0, -4.2, 8.6, 0.3], [0, 4.2, 8.6, 0.3], [-4.2, 0, 0.3, 8.6], [4.2, 0, 0.3, 8.6]] as const)
      this.addBox(S, BAY.x + dx, 0.25, BAY.z + dz, w, 0.04, d, 0x3cdc5a);
    this.marker('ring', BAY.x, 0.3, BAY.z, 4.2, 0x3cdc5a);
    for (let x = CX - HW; x <= CX + HW; x += 4) {
      if (Math.abs(x - CX) < 5 && Math.abs(x - CX) > 0) continue;
      this.addBoxBottom(S, x, 0.18, CZ - HD, 0.25, 3.2, 0.25, STEEL);
      this.addBoxBottom(S, x, 0.18, CZ + HD, 0.25, 3.2, 0.25, STEEL);
    }
    for (let z = CZ - HD; z <= CZ + HD; z += 4) { this.addBoxBottom(S, CX - HW, 0.18, z, 0.25, 3.2, 0.25, STEEL); this.addBoxBottom(S, CX + HW, 0.18, z, 0.25, 3.2, 0.25, STEEL); }
    this.addBoxBottom(S, CX - HW + 15, 0.18, CZ - HD, 30, 0.15, 0.1, STEEL); this.addBoxBottom(S, CX + HW - 15, 0.18, CZ - HD, 30, 0.15, 0.1, STEEL);
    this.addBoxBottom(S, CX - HW + 15, 0.18 + 2.2, CZ - HD, 30, 0.15, 0.1, STEEL); this.addBoxBottom(S, CX + HW - 15, 0.18 + 2.2, CZ - HD, 30, 0.15, 0.1, STEEL);
    this.addBoxBottom(S, CX - HW + 15, 0.18, CZ + HD, 30, 0.15, 0.1, STEEL); this.addBoxBottom(S, CX + HW - 15, 0.18, CZ + HD, 30, 0.15, 0.1, STEEL);
    this.addBoxBottom(S, CX - HW + 15, 0.18 + 2.2, CZ + HD, 30, 0.15, 0.1, STEEL); this.addBoxBottom(S, CX + HW - 15, 0.18 + 2.2, CZ + HD, 30, 0.15, 0.1, STEEL);
    this.solid(CX - HW, 0.18, CZ, 0.2, 1.6, HD); this.solid(CX + HW, 0.18, CZ, 0.2, 1.6, HD);
    this.solid(CX - 17.5, 0.18, CZ - HD, 15, 1.6, 0.2); this.solid(CX + 17.5, 0.18, CZ - HD, 15, 1.6, 0.2);
    this.solid(CX, 0.18, CZ + HD, HW, 1.6, 0.2);
    this.addBoxBottom(S, GATE.x - 4.5, 0.18, GATE.z, 0.5, 4.2, 0.5, YELLOW); this.addBoxBottom(S, GATE.x + 4.5, 0.18, GATE.z, 0.5, 4.2, 0.5, YELLOW);
    this.addBox(S, GATE.x, 0.18 + 3.9, GATE.z, 9.6, 0.2, 0.2, DARK);
    this.marker('orb', GATE.x - 4.5, 0.18 + 4.4, GATE.z, 0.35, 0xff4040); this.marker('orb', GATE.x + 4.5, 0.18 + 4.4, GATE.z, 0.35, 0x3cdc5a);
    const c = CABIN;
    this.addBoxBottom(S, c.x, 0.18, c.z, 7, 3.2, 5, 0x6a5a44); this.addBoxBottom(S, c.x, 0.18 + 3.2, c.z, 7.4, 0.15, 5.4, RUST);
    this.addBox(G, c.x, 0.18 + 1.8, c.z - 2.55, 5.6, 1.2, 0.05, 0xa8d8e8);
    this.addBox(G, c.x + 3.55, 0.18 + 1.8, c.z, 0.05, 1.2, 3.4, 0xa8d8e8);
    this.addBoxBottom(S, c.x - 2.4, 0.18, c.z - 2.6, 1.1, 2.3, 0.15, DARK);
    this.marker('orb', c.x, 0.18 + 3.7, c.z, 0.3, 0xfff0c8);
    this.solid(c.x, 0.18, c.z, 3.5, 1.6, 2.5);
    const rng = mulberry(536);
    for (const [lx, lz] of [[CX - 24, CZ - 18], [CX + 10, CZ - 18], [CX - 24, CZ + 18], [CX + 10, CZ + 18]] as const) {
      this.addCyl(S, lx, 0.18, lz, 0.12, 6, STEEL, 6); this.marker('orb', lx, 0.18 + 6.1, lz, 0.35, 0xfff0c8);
      this.solid(lx, 0.18, lz, 0.2, 3, 0.2);
    }
    for (let i = 0; i < 10; i++) this.addCyl(S, CX - 26 + rng() * 52, 0.18, CZ + 12 + rng() * 8, 0.32, 0.95, i % 2 ? 0xc23b2a : 0xd8d8d8, 10);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#14100a'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#d8b020'; g.shadowBlur = 12; g.fillStyle = '#ffe9b0'; g.fillText('RUST DOCKS TERMINAL', 256, 34);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.5),
      new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    sign.position.set(CX, 5.6, CZ - HD - 0.35); sign.name = 'dock-yard-sign'; this.root.add(sign);
  }

  private buildContainers() {
    let idx = 0;
    for (const row of [-13, -5]) for (const cx of [-18, -6, 6, 18]) for (let lvl = 0; lvl < 3; lvl++) {
      this.addBox(this.staticParts, CX + cx, 0.18 + 1.3 + lvl * 2.6, CZ + row, 6.06, 2.6, 2.44, COLORS[idx % 6]); idx++;
    }
    for (const row of [-13, -5]) for (const cx of [-18, -6, 6, 18]) this.solid(CX + cx, 0.18, CZ + row, 3.1, 3.9, 1.3);
    this.craneLoad = new THREE.Mesh(this.tinted(new THREE.BoxGeometry(6.06, 2.6, 2.44), 0x2a6ab0), this.staticMat);
    this.craneLoad.name = 'dock-yard-crane-load'; this.craneLoad.visible = false; this.craneLoad.castShadow = true;
    this.root.add(this.craneLoad);
  }

  private buildCranes() {
    const ORANGE = 0xc97a1a;
    const mk = (x: number, z: number) => {
      const S = this.staticParts;
      for (const sx of [-6.5, 6.5]) for (const sz of [-2, 2]) this.addBox(S, x + sx, 0.18 + 12, z + sz, 0.7, 24, 0.7, ORANGE);
      this.addBox(S, x, 0.18 + 24, z, 17, 1.2, 2.4, ORANGE);
      this.addBox(S, x + 4.5, 0.18 + 22.6, z, 2.6, 2.2, 2.2, DARK);
      this.addBox(this.glowParts, x + 4.5, 0.18 + 23.1, z, 2.4, 1.0, 2.24, 0x9ad8e8);
      const trolley = new THREE.Group();
      const parts: THREE.BufferGeometry[] = [];
      this.addBox(parts, 0, 0, 0, 1.6, 1.0, 1.8, DARK);
      this.addCyl(parts, 0, -6.5, 0, 0.03, 6, DARK, 5);
      this.addBox(parts, 0, -6.4, 0, 5.6, 0.35, 2.2, DARK);
      const tm = this.flushParts(parts, this.staticMat, 'dock-yard-trolley', false); if (tm) trolley.add(tm);
      // trolley is child of an offset group so its sway stays local; anchor it at crane position
      trolley.position.set(x - 4, 0.18 + 23.3, z); trolley.name = 'dock-yard-crane-trolley';
      this.craneTrolleys.push(trolley); this.root.add(trolley);
      for (const sx of [-6.5, 6.5]) for (const sz of [-2, 2]) this.solid(x + sx, 0.18, z + sz, 0.5, 2, 0.5);
    };
    mk(CX - 12, CZ - 9); mk(CX + 12, CZ - 9);
  }

  private buildWorkers() {
    const posts: { x: number; z: number }[] = [
      { x: CX - 20, z: CZ - 2 }, { x: CX - 8, z: CZ + 4 }, { x: CX + 8, z: CZ - 2 }, { x: CX + 16, z: CZ + 2 },
      { x: CX - 14, z: CZ - 16 }, { x: CX + 2, z: CZ - 16 },
    ];
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS.man);
      const female = i % 2 === 1;
      m.applyLook(randomLook('worker', female, () => 0.15 + i * 0.13));
      m.object.position.set(posts[i].x, FY, posts[i].z);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.root.add(m.object);
      this.workers.push({ model: m, home: posts[i], night: { x: CABIN.x - 2.4 + (i % 3) * 1.4, z: CABIN.z + 1.6 }, phase: i * 1.7 });
    }
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }

  private startForklift() {
    this.mode = 'forklift'; this.t = 0; this.sway = 0; this.height = 0; this.liftLevel = 0;
    this.showPanel('FORKLIFT LIFT', 'HOLD E to lift - release to settle the sway in the green');
    this.setHint('');
  }
  private endForklift(ok: boolean) {
    this.mode = 'none'; this.hidePanel();
    if (ok) {
      const pay = 120 + Math.floor(Math.random() * 181); this.loads++;
      this.game.bus.emit('cash', { amount: pay, reason: 'dockyard forklift lift' });
      this.game.bus.emit('toast', { big: 'LOAD STACKED!', small: `Level 3 clean - +${pay} dollars` });
    } else {
      this.game.bus.emit('cash', { amount: -25, reason: 'dockyard topple' });
      this.game.bus.emit('toast', { big: 'LOAD TOPPLED', small: 'Cleanup crew charged you 25 dollars' });
      this.game.shake += 0.01;
    }
  }
  private startCrane() {
    this.mode = 'crane'; this.t = 0; this.cranePhase = 0;
    this.craneFrom.set(CX - 18, 7.8, CZ - 13); this.craneTo.set(CX + 12, 7.8, CZ + 20);
    this.craneLoad.visible = true; this.craneLoad.position.copy(this.craneFrom);
    this.showPanel('CRANE CYCLE', 'Ship-side to rail-side - hold on, the big girl is moving');
    this.setHint('');
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = dist <= 120;
    this.root.visible = this.visible;
    const hour = this.game.gfx.timeOfDay;
    const onShift = hour >= 8 && hour < 17;
    // ---- active minigames run even if the player walks off (they end on timeout / exit) ----
    if (this.mode === 'forklift') {
      this.t += dt;
      const holding = this.game.input.down('KeyE');
      if (holding) { this.height = Math.min(3, this.height + dt * 0.9); this.sway += Math.sin(this.t * 3.1) * dt * 1.4; }
      else this.sway *= Math.exp(-dt * 1.8);
      this.sway = THREE.MathUtils.clamp(this.sway, -0.9, 0.9);
      const level = Math.floor(this.height);
      if (level > this.liftLevel) {
        if (Math.abs(this.sway) < 0.2) { this.liftLevel = level; this.sway = 0; this.height = level; }
        else { this.endForklift(false); return; }
      }
      const remain = Math.max(0, 10 - this.t);
      this.showPanel('FORKLIFT LIFT', `HEIGHT ${this.liftLevel}/3 - ${holding ? 'LIFTING' : 'SETTLING'} - ${remain.toFixed(0)} s left`);
      this.pFill.style.width = `${(remain / 10 * 100).toFixed(1)}%`;
      this.pMark.style.left = `${((this.sway + 1) / 2 * 100).toFixed(1)}%`;
      this.pZone.style.left = '40%'; this.pZone.style.width = '20%';
      if (this.liftLevel >= 3) this.endForklift(true);
      else if (this.t >= 10) this.endForklift(false);
      return;
    }
    if (this.mode === 'crane') {
      this.t += dt; this.cranePhase = Math.min(1, this.t / 8);
      const k = this.cranePhase * this.cranePhase * (3 - 2 * this.cranePhase);
      this.craneLoad.position.lerpVectors(this.craneFrom, this.craneTo, k);
      this.craneLoad.position.y += Math.sin(this.cranePhase * Math.PI) * 1.2;
      const trolley = this.craneTrolleys[1];
      if (trolley) trolley.position.x = CX + 12 + (-6 + this.cranePhase * 12);
      this.showPanel('CRANE CYCLE', `Moving container... ${Math.round(this.cranePhase * 100)}%`);
      this.pFill.style.width = `${(this.cranePhase * 100).toFixed(1)}%`; this.pMark.style.left = '50%';
      if (this.cranePhase >= 1) {
        this.mode = 'none'; this.hidePanel(); this.craneLoad.visible = false; this.loads++;
        this.game.bus.emit('cash', { amount: 400, reason: 'dockyard crane cycle' });
        this.game.bus.emit('toast', { big: 'CRANE CYCLE DONE', small: '+400 dollars - ship-side to rail-side' });
      }
      return;
    }
    if (dist > 600) return;
    // ---- idle / prompts ----
    const pv = this.game.player.vehicle;
    const nearForklift = pv === this.forklift;
    const nearCabin = !pv && Math.hypot(p.x - CABIN.x, p.z - (CABIN.z + 3)) < 3.4;
    // unlock: drive (in any vehicle) into the yard slow
    if (pv && this.inYard(pv.position.x, pv.position.z) && !this.unlocked && Math.abs(pv.speed) <= 8 / 3.6) {
      this.unlocked = true;
      this.game.bus.emit('toast', { big: 'YARD UNLOCKED', small: 'Slow and steady - forklift and crane jobs open' });
    }
    let hint = '';
    if (pv && pv === this.forklift && this.unlocked && Math.abs(pv.speed) < 1) hint = 'E - Lift a container to the marked bay';
    else if (nearCabin && this.unlocked) hint = 'E - Run a crane cycle (+400 dollars)';
    else if (nearCabin && !this.unlocked) hint = 'Drive in under 8 km/h to unlock the yard';
    else if (pv === this.forklift && !this.unlocked) hint = 'Enter the yard under 8 km/h first';
    this.setHint(hint);
    if (hint && this.game.input.pressed('KeyE')) {
      if (nearForklift) this.startForklift(); else if (nearCabin) this.startCrane();
    }
    // ---- workers: day patrol, night inside the cabin ----
    if (dist < 600) {
      for (const w of this.workers) {
        const target = onShift ? w.home : w.night;
        const o = w.model.object;
        o.visible = true;
        const dx = target.x - o.position.x, dz = target.z - o.position.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.4) { const sp = onShift ? 1.1 : 0.5; o.position.x += dx / d * sp * dt; o.position.z += dz / d * sp * dt; o.rotation.y = Math.atan2(dx, dz); }
        else o.rotation.y += Math.sin(this.game.time * 0.5 + w.phase) * dt * 0.6;
        if (dist < 120) { try { w.model.update(dt); } catch { /* model not ready yet */ } }
      }
      // idle crane trolley sway
      if (this.craneTrolleys[0]) this.craneTrolleys[0].position.x = CX - 12 + (-4 + Math.sin(this.game.time * 0.3) * 0.6);
    }
  }

  dispose() {
    for (const h of this.markers) h.remove();
    this.markers.length = 0;
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.name.startsWith('dock-yard-')) m.geometry.dispose(); });
    delete (this.game as any).dockYard;
  }
}
