/**
 * S69 — The Storm Lab: a 20 x 12 m walk-in municipal storm bunker at block centre
 * (451, 41) in Palm Flats, north door at (451, 33) facing -z. Room / INTERIORS
 * pattern (id 'stormlab'), so InteriorLife opens the door and portal-culls it.
 * Inside: 3 weather consoles (rain cell, lightning rig, fog bank), a live weather
 * map wall, gauges, a test-chamber window and a flooded floor channel; 1
 * technician and 4 engineers. DO: press E at a console to run a 90 s experiment —
 * a timing bar sweeps and pressing E in the green zone scores a hit and fires
 * that console's effect (local rain, an S14 lightning bolt, or local fog). 3 hits
 * pay a 200-450 dollar research grant; 3 misses flood the chamber and end it.
 * Open 08:00-18:00, red warning lamps at night. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 451, CZ = 41;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const PANEL = 0x2a3238, PANEL2 = 0x38434c, STEEL = 0x8a98a4, STEEL_D = 0x55616c, CYAN = 0x27d8e8;
const SCREEN = 0x2ec8d8, AMBER = 0xffb03a, RED = 0xe83a3a, GREEN = 0x3ae07a, WOOD = 0x6a5236;

type Kind = 'rain' | 'lightning' | 'fog';
interface ConsoleDef { kind: Kind; name: string; x: number; z: number; front: number; color: number; }
interface Exp { kind: Kind; left: number; hits: number; misses: number; elapsed: number; zoneLo: number; zoneHi: number; }
interface Person { model: CharacterModel; phase: number; }

export class RoomStormLab implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pZone: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private mapMat!: THREE.MeshStandardMaterial;
  // The file's only four private materials: glow (screens + tank coil), map,
  // sign, and the shared rain points. Everything else is a registry-shared look.
  private glowMat!: THREE.MeshStandardMaterial;
  private standMat = mats.std({ vertexColors: true, roughness: 0.85 });
  private people: Person[] = [];
  private consoles: ConsoleDef[] = [];
  private needles: THREE.Mesh[] = [];
  private chamberWater!: THREE.Mesh;
  private channelWater!: THREE.Mesh;
  private mapTex!: THREE.CanvasTexture;
  private mapCtx!: CanvasRenderingContext2D;
  private mapTimer = 0;
  private exp: Exp | null = null;
  private rainUntil = 0;
  private fogUntil = 0;
  private floodUntil = 0;
  private rainPoints!: THREE.Points;
  private rainPos = new Float32Array(240 * 3);
  private rainVel = new Float32Array(240);
  private fogMesh!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  // ---- Seed Run (exterior storm tank, front of the lab) ----
  private frontGroup = new THREE.Group();
  private disposed = false;
  private tankPoints!: THREE.Points;
  private tankPos = new Float32Array(120 * 3);
  private pointsMat!: THREE.PointsMaterial;
  private cellRings: InstHandle[] = [];
  private lastRainVis = false;
  private lastFogVis = false;
  private lastFrontVis = true;
  private lastOpen = -1;
  private lastPtsOp = -1;
  private lastGlow = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private seedRunning = false;
  private seedLeft = 0;
  private seedCount = 0;
  private seedPot = 0;
  private seedFlash = 0;
  private boltT = 2;
  private wxHeld: string | null = null;
  private wxAutoHeld: boolean | null = null;
  private wxApplied = '';
  private shownSeeds = -1;

  constructor(private game: Game) {
    (game as any).stormLab = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8f0ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,18,24,.94);border:1px solid #27d8e8;border-radius:10px;padding:12px 16px;color:#c8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(39,216,232,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8f0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#ffd76a;position:absolute;top:0;left:0';
    this.pZone = document.createElement('div');
    this.pZone.style.cssText = 'position:absolute;top:-2px;bottom:-2px;background:rgba(58,224,122,.55);border:1px solid #3ae07a;box-shadow:0 0 10px rgba(58,224,122,.7)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#101e26;border:1px solid #27d8e8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pZone);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildEffects();
    this.buildPeople();
    this.buildFront();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      experiment: this.exp ? this.exp.kind : '', score: this.exp ? this.exp.hits : 0,
      hits: this.exp ? this.exp.hits : 0, misses: this.exp ? this.exp.misses : 0,
      rain: this.game.time < this.rainUntil, fog: this.game.time < this.fogUntil,
      flooded: this.game.time < this.floodUntil, consoles: this.consoles.length,
      people: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
      seedRun: this.seedRunning, seeds: this.seedCount, seedPot: this.seedPot, seedLeft: Math.max(0, Math.ceil(this.seedLeft)),
    };
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
  }
  private camFar(): boolean {
    const c = this.game.gfx.camera.position;
    return (c.x - CX) * (c.x - CX) + (c.z - CZ) * (c.z - CZ) > 200 * 200;
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    this.glowMat = mats.unique({ color: 0x0a1418, emissive: CYAN, emissiveIntensity: 0.9, roughness: 0.3 });
    const root = new THREE.Group(); root.name = 'stormlab-root'; this.game.gfx.scene.add(root);
    const r = new Room('Stormlab', this.game.world, root, 0xb8ecff);
    this.room = r;
    const k = r.kit;
    // hazard-stripe floor tiles + plain slabs
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++) {
      const stripe = j === 10 || j === 1;
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, stripe ? ((i % 2) ? AMBER : 0x22262a) : ((i + j) % 2 ? 0x39434c : 0x2f383f), 0, stripe ? 0.25 : 0, 4);
    }
    // walls: south + sides solid; north with door gap and two windows
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PANEL);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PANEL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.2), FY, this.Z(-HD), 8.3, H, 0.15, PANEL);
    k.box(this.X(6.2), FY, this.Z(-HD), 8.3, H, 0.15, PANEL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, PANEL);
    r.solid(this.X(-6.2), FY, this.Z(-HD), 4.15, H / 2, 0.08);
    r.solid(this.X(6.2), FY, this.Z(-HD), 4.15, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.5), FY, this.Z(-HD), 2.4, 1.1, 0.15, PANEL);
      k.box(this.X(s * 4.5), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, PANEL);
      pane(r.ext, this.X(s * 4.5), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'stormlab-glass');
      r.window(this.X(s * 4.5), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.5), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xa8e0ff, 'stormlab-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8dee2, true);
    for (const u of [-6, 0, 6]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // red warning lamps: one merged vertex-colour mesh, static red dots
    const warnGeos: THREE.BufferGeometry[] = [];
    for (const [u, v] of [[-8.5, -5], [8.5, -5], [-8.5, 5], [8.5, 5]] as [number, number][]) {
      const s = new THREE.SphereGeometry(0.13, 10, 8).toNonIndexed();
      s.translate(this.X(u), FY + H - 0.35, this.Z(v)); warnGeos.push(this.tint(s, RED));
      k.box(this.X(u), FY + H - 0.22, this.Z(v), 0.3, 0.06, 0.3, STEEL_D);
    }
    const warnGeo = mergeGeometries(warnGeos, false); warnGeos.forEach((g) => g.dispose());
    if (warnGeo) { const wm = new THREE.Mesh(warnGeo, this.standMat); wm.name = 'stormlab-warning'; r.group.add(wm); }
    // ---- 3 consoles along the south wall ----
    const defs: ConsoleDef[] = [
      { kind: 'rain', name: 'RAIN CELL', x: this.X(-7), z: this.Z(4.9), front: -1.5, color: CYAN },
      { kind: 'lightning', name: 'LIGHTNING RIG', x: this.X(0), z: this.Z(4.9), front: -1.5, color: AMBER },
      { kind: 'fog', name: 'FOG BANK', x: this.X(7), z: this.Z(4.9), front: -1.5, color: 0xb8c8d8 },
    ];
    const screenGeos: THREE.BufferGeometry[] = [];
    for (const c of defs) {
      this.consoles.push(c);
      k.box(c.x, FY, c.z, 3.4, 1.05, 0.9, STEEL_D);
      k.box(c.x, FY + 1.05, c.z, 3.6, 0.06, 1.1, STEEL);
      k.box(c.x - 1.2, FY + 1.1, c.z, 0.7, 0.25, 0.4, 0x1a2228); // keyboard
      k.box(c.x + 1.25, FY + 1.1, c.z - 0.1, 0.16, 0.16, 0.16, RED, 0, 1.2); // big red lever button
      for (let i = 0; i < 5; i++) k.box(c.x - 0.7 + i * 0.35, FY + 1.12, c.z + 0.35, 0.22, 0.04, 0.12, [GREEN, AMBER, RED, CYAN, GREEN][i], 0, 0.9);
      const sg = new THREE.BoxGeometry(1.6, 0.95, 0.08).toNonIndexed();
      sg.translate(c.x + 0.5, FY + 1.9, c.z - 0.3); screenGeos.push(sg);
      k.box(c.x + 0.5, FY + 1.05, c.z - 0.3, 0.3, 0.9, 0.3, STEEL_D); // screen stand
      r.solid(c.x, FY, c.z, 1.7, 0.52, 0.45);
      r.lamp(c.x, FY + 2.4, c.z, 3.6);
      r.look(c.x, FY, c.z - 1.6, 0);
    }
    const screenGeo = mergeGeometries(screenGeos, false); screenGeos.forEach((g) => g.dispose());
    if (screenGeo) { const scr = new THREE.Mesh(screenGeo, this.glowMat); scr.name = 'stormlab-screens'; r.group.add(scr); }
    // ---- weather map wall on the west wall ----
    k.box(this.X(-HW + 0.1), FY + 1.4, CZ, 0.06, 2.6, 9.4, STEEL_D);
    k.box(this.X(-HW + 0.16), FY + 2.8, CZ, 0.04, 0.1, 9.6, STEEL);
    this.mapTex = canvasTex(512, 320, () => {});
    this.mapMat = mats.unique({ map: this.mapTex, emissive: 0xffffff, emissiveIntensity: 0.85, roughness: 0.4 });
    this.mapMat.emissiveMap = this.mapTex;
    const mapMesh = new THREE.Mesh(new THREE.PlaneGeometry(9.2, 2.4), this.mapMat);
    mapMesh.position.set(this.X(-HW + 0.14), FY + 1.4, CZ); mapMesh.rotation.y = Math.PI / 2;
    mapMesh.name = 'stormlab-weathermap'; r.group.add(mapMesh);
    this.mapCtx = this.mapTex.image.getContext('2d') as CanvasRenderingContext2D;
    this.drawMap(0);
    r.look(this.X(-8.6), FY, CZ, Math.PI / 2);
    // ---- gauges + pipes on the east wall ----
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.5 + i * 1.8);
      k.prism(this.X(HW - 0.15), FY + 2.1, z, 0.34, 0.09, STEEL, 12);
      k.box(this.X(HW - 0.15), FY + 2.1, z, 0.62, 0.62, 0.03, 0x10181e);
      const needle = new THREE.Mesh(this.tint(new THREE.BoxGeometry(0.03, 0.5, 0.02), RED), this.standMat);
      needle.geometry.translate(0, 0.25, 0);
      needle.position.set(this.X(HW - 0.18), FY + 1.85, z); needle.name = `stormlab-gauge-${i}`;
      r.group.add(needle); this.needles.push(needle);
    }
    k.box(this.X(HW - 0.12), FY + 2.9, CZ, 0.1, 0.1, D - 0.4, STEEL_D);
    k.box(this.X(HW - 0.3), FY + 2.9, CZ, 0.1, 0.1, D - 0.4, CYAN, 0, 0.4);
    for (const z of [-4, 0, 4]) k.prism(this.X(HW - 0.12), FY + 2.9, this.Z(z), 0.14, 0.34, RED, 8);
    // ---- test chamber: glass tank in the SE corner, animated water ----
    k.box(this.X(8.2), FY, this.Z(2.2), 3.2, 0.5, 2.4, STEEL_D);
    r.solid(this.X(8.2), FY, this.Z(2.2), 1.6, 0.25, 1.2);
    r.glass(this.X(8.2), FY + 0.5, this.Z(2.2), 3.2, 1.6, 2.4);
    this.chamberWater = new THREE.Mesh(this.tint(new THREE.BoxGeometry(3.0, 0.5, 2.2), 0x2a8ab8), this.standMat);
    this.chamberWater.position.set(this.X(8.2), FY + 0.75, this.Z(2.2)); this.chamberWater.name = 'stormlab-chamber-water';
    r.group.add(this.chamberWater);
    for (let i = 0; i < 3; i++) k.prism(this.X(7.1 + i * 1.1), FY + 0.5, this.Z(2.2), 0.09, 1.5, STEEL, 6);
    k.box(this.X(8.2), FY + 2.1, this.Z(2.2), 3.2, 0.12, 2.4, STEEL_D);
    r.lamp(this.X(8.2), FY + 2.4, this.Z(2.2), 3.2);
    // ---- flooded floor channel along the west side ----
    k.box(this.X(-8.5), FY, CZ, 1.3, 0.12, D - 2, STEEL_D);
    this.channelWater = new THREE.Mesh(this.tint(new THREE.PlaneGeometry(1.1, D - 2.2), 0x3a9ac8), this.standMat);
    this.channelWater.rotation.x = -Math.PI / 2;
    this.channelWater.position.set(this.X(-8.5), FY + 0.14, CZ); this.channelWater.name = 'stormlab-channel-water';
    r.group.add(this.channelWater);
    // ceiling cable runs + crates / spare parts in the NW corner
    for (const u of [-4, 0, 4]) k.box(this.X(u), FY + H - 0.25, this.Z(-5.2), 0.08, 0.08, 9, STEEL_D);
    for (let i = 0; i < 4; i++) k.box(this.X(-5.2 + (i % 2) * 1.2), FY, this.Z(-4.9), 1.1, 0.7 + (i % 3) * 0.2, 1.1, [WOOD, STEEL_D, 0x4a5a42, 0x7a3a2a][i]);
    r.solid(this.X(-4.6), FY, this.Z(-4.9), 1.2, 0.4, 1.2);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), CYAN);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8.6), y: FY, z: CZ, yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Stormlab@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a5560);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, CYAN); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, CYAN); }
    roomShell(r, ex, 0xa8a49a, false, 4);
    ex.flush(r.ext, 'stormlab-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#0a1a22'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#27d8e8'; g.shadowBlur = 16; g.fillStyle = '#d8fbff'; g.fillText('THE STORM LAB', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'stormlab-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildEffects() {
    // rain streaks over the district around the lab (scene-level, one Points draw)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < 240; i++) {
      this.rainPos[i * 3] = CX + (Math.random() - 0.5) * 90;
      this.rainPos[i * 3 + 1] = 2 + Math.random() * 16;
      this.rainPos[i * 3 + 2] = CZ + (Math.random() - 0.5) * 90;
      this.rainVel[i] = 9 + Math.random() * 6;
    }
    this.pointsMat = new THREE.PointsMaterial({ color: 0x9ac8e8, size: 0.18, sizeAttenuation: true, transparent: true, opacity: 0.7, depthWrite: false, fog: false });
    this.rainPoints = new THREE.Points(geo, this.pointsMat);
    this.rainPoints.name = 'stormlab-rain'; this.rainPoints.frustumCulled = false; this.rainPoints.visible = false;
    this.game.gfx.scene.add(this.rainPoints);
    // local fog puffs: one InstancedMesh of soft spheres
    this.fogMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8),
      mats.basic({ color: 0xc8d4dc, transparent: true, opacity: 0.16, depthWrite: false, fog: false }), 24);
    this.fogMesh.name = 'stormlab-fog'; this.fogMesh.frustumCulled = false; this.fogMesh.visible = false;
    this.game.gfx.scene.add(this.fogMesh);
  }

  private person(female: boolean, x: number, z: number, yaw: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37 });
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(-8.6), CZ, Math.PI / 2); // technician at the weather map
    this.person(false, this.X(-7), this.Z(3.3), Math.PI); // rain cell engineer
    this.person(true, CX, this.Z(3.3), Math.PI); // lightning rig engineer
    this.person(false, this.X(7), this.Z(3.3), Math.PI); // fog bank engineer
    this.person(true, this.X(6.4), this.Z(2.2), -Math.PI / 2); // chamber engineer
  }

  // ---- exterior front: stucco facade, glass storm tank, coral vent ----
  private buildFront() {
    this.frontGroup.name = 'storm-lab-front';
    this.game.gfx.scene.add(this.frontGroup);
    const parts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(this.tint(g, hex));
    };
    const FZ = CZ - HD; // 35, north wall face
    box(0xd9c9b0, 20.2, 3.6, 0.18, CX, FY + 1.8, FZ - 0.12); // stucco front
    box(0xff7a5c, 20.5, 0.28, 0.34, CX, FY + 3.72, FZ - 0.12); // coral cornice
    box(0x8a98a4, 20.2, 0.12, 0.3, CX, FY + 0.12, FZ - 0.12); // steel kick plate
    // glass storm tank (TX 458.5, TZ 33.2) on a plinth, roof slab + coil
    const TX = 458.5, TZ = 33.2;
    box(0x55616c, 3.7, 0.5, 2.7, TX, 0.25, TZ);
    for (const dx of [-1.55, 1.55]) for (const dz of [-1.15, 1.15]) box(0x8a98a4, 0.14, 1.9, 0.14, TX + dx, 1.45, TZ + dz);
    box(0x55616c, 3.7, 0.14, 2.7, TX, 2.47, TZ);
    box(0x27d8e8, 3.0, 0.1, 2.0, TX, 0.62, TZ); // water base
    // coral roof vent rising from the parapet at the west end
    const vent = new THREE.CylinderGeometry(0.55, 0.62, 1.15, 12).toNonIndexed(); vent.translate(445, FY + 4.35, FZ - 0.35); parts.push(this.tint(vent, 0xff7a5c));
    const cap = new THREE.ConeGeometry(0.78, 0.5, 12).toNonIndexed(); cap.translate(445, FY + 5.17, FZ - 0.35); parts.push(this.tint(cap, 0xe85a3a));
    box(0x8a98a4, 0.9, 0.3, 0.9, 445, FY + 3.85, FZ - 0.35);
    box(0x27d8e8, 0.5, 0.08, 0.5, 445, FY + 5.0, FZ - 0.35);
    for (let i = 0; i < 6; i++) box(0x3a4a52, 1.3, 0.06, 1.3, 454.3 + i * 1.65, 0.03, 31.1); // cell pads
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.standMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.frontGroup.add(mesh);
    }
    const glass = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.9, 2.2), mats.look('glass'));
    glass.position.set(TX, 1.45, TZ); glass.name = 'storm-lab-tank-glass'; this.frontGroup.add(glass);
    const coilG = new THREE.CylinderGeometry(0.09, 0.09, 1.8, 8).toNonIndexed(); coilG.translate(TX - 1.35, 1.45, TZ);
    const stripG = new THREE.BoxGeometry(3.2, 0.08, 2.2).toNonIndexed(); stripG.translate(TX, 0.58, TZ);
    const glowGeo = mergeGeometries([coilG, stripG], false); coilG.dispose(); stripG.dispose();
    if (glowGeo) { const glowMesh = new THREE.Mesh(glowGeo, this.glowMat); glowMesh.name = 'storm-lab-tank-glow'; this.frontGroup.add(glowMesh); }
    // one Points pool for the tank rain
    for (let i = 0; i < 120; i++) {
      this.tankPos[i * 3] = TX + (Math.random() - 0.5) * 2.8;
      this.tankPos[i * 3 + 1] = 0.7 + Math.random() * 1.7;
      this.tankPos[i * 3 + 2] = TZ + (Math.random() - 0.5) * 1.8;
    }
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute('position', new THREE.BufferAttribute(this.tankPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.tankPoints = new THREE.Points(pgeo, this.pointsMat);
    this.tankPoints.name = 'storm-lab-tank-rain'; this.tankPoints.frustumCulled = false;
    this.frontGroup.add(this.tankPoints);
    // 6 cell pads in front of the tank
    for (let i = 0; i < 6; i++) {
      this.cellRings.push(inst.add('ring', { x: 454.3 + i * 1.65, y: 0.05, z: 31.1, scale: 1.1, color: 0x33525c, owner: this.frontGroup }));
    }
    // 6 PropKit props only: neon, lamp, desk, stall, floodlight, sign
    props.add(this.frontGroup, 'neon', { x: CX, y: 2.95, z: FZ - 0.35, rotY: Math.PI, text: 'STORM LAB', color: 0x27d8e8 });
    props.add(this.frontGroup, 'lamp', { x: 443.8, z: 33.5 });
    props.add(this.frontGroup, 'desk', { x: 447.5, z: 33.6, rotY: Math.PI, text: 'BRIEFING' });
    props.add(this.frontGroup, 'stall', { x: 454.2, z: 34.0, text: 'GEAR', color: 0xff7a5c });
    props.add(this.frontGroup, 'floodlight', { x: 461.5, z: 33.8 });
    props.add(this.frontGroup, 'sign', { x: 445.8, z: 33.2, rotY: Math.PI, text: 'SEED RUN\n40 EACH', color: 0x27d8e8 });
  }

  private setSeedHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private seedWx() {
    const wx: any = (this.game as any).weather; if (!wx?.setWeather) return;
    const want = this.seedCount >= 4 ? 'storm' : this.seedCount >= 2 ? 'rain' : 'overcast';
    if (want !== this.wxApplied) { this.wxApplied = want; try { wx.setWeather(want, false); } catch { /* weather optional */ } }
  }

  private startSeedRun() {
    if (this.seedRunning || this.disposed) return;
    this.seedRunning = true; this.seedLeft = 120; this.seedCount = 0; this.seedPot = 0; this.shownSeeds = -1;
    const wx: any = (this.game as any).weather;
    if (wx) { this.wxHeld = wx.name ?? null; this.wxAutoHeld = wx.auto ?? null; if (wx.auto !== false) { try { wx.auto = false; } catch { /* ignore */ } } }
    this.wxApplied = ''; this.seedWx();
    this.game.hud.toast('SEED RUN', 'Seed 6 cells - every seed raises the wind');
  }

  private endSeedRun(paid: number, why: string) {
    if (!this.seedRunning) return;
    this.seedRunning = false; this.seedPot = 0; this.seedCount = 0; this.shownSeeds = -1;
    const wx: any = (this.game as any).weather;
    if (wx && this.wxHeld) { try { wx.setWeather(this.wxHeld, false); } catch { /* ignore */ } }
    if (wx && this.wxAutoHeld !== null) { try { wx.auto = this.wxAutoHeld; } catch { /* ignore */ } }
    this.wxHeld = null; this.wxAutoHeld = null; this.wxApplied = '';
    if (paid > 0) this.game.bus.emit('cash', { amount: paid, reason: 'storm lab seed run' });
    this.game.hud.toast(why, paid > 0 ? `+${paid} dollars` : 'The pot blows away');
    this.setSeedHud('');
  }

  private seedCell() {
    if (!this.seedRunning || this.seedCount >= 6) return;
    this.seedCount++; this.seedPot += PAY.petty;
    // wind = seedCount notches; a gust over 6 knocks 10 s off the run
    const gust = 1 + Math.floor(Math.random() * (3 + this.seedCount));
    if (gust > 6) {
      this.seedLeft -= 10; this.seedFlash = 1;
      this.game.bus.emit('toast', { big: 'GUST!', small: `Wind ${this.seedCount} - gust ${gust} knocks 10 s off the run` });
    } else {
      this.game.hud.toast(`CELL ${this.seedCount}/6 SEEDED`, `+${PAY.petty} dollars to the pot - wind ${this.seedCount}`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(458.5, 1.5, 33.2) });
    this.seedWx();
    if (this.seedCount >= 6) { this.endSeedRun(this.seedPot + PAY.job, 'FULL CELL - BONUS'); return; }
    if (this.seedLeft <= 0) this.endSeedRun(0, 'TIME UP');
  }

  private updateSeed(dt: number, pd: number) {
    if (this.disposed || pd > 600 || this.game.player.vehicle || this.game.dead) return;
    if (this.seedRunning) {
      this.seedLeft -= dt;
      if (this.seedLeft <= 0) { this.endSeedRun(0, 'TIME UP'); return; }
      this.seedFlash = Math.max(0, this.seedFlash - dt * 2.5);
      if (this.seedCount >= 3) { this.boltT -= dt; if (this.boltT <= 0) { this.boltT = 1.2 + Math.random() * 1.8; this.seedFlash = 1; } }
      this.setSeedHud(`SEED RUN ${this.seedCount}/6 - pot ${this.seedPot} - wind ${this.seedCount} - ${Math.ceil(this.seedLeft)}s left`);
      const p = this.game.player.position;
      if ((p.x - 458.5) ** 2 + (p.z - 33.2) ** 2 < 20) {
        (this.game as any).interact?.offer({ id: 'stormlab-seed', x: 458.5, y: 1, z: 33.2, r: 4.5, priority: 4, label: `Seed cell ${this.seedCount + 1}/6 - +${PAY.petty} dollars, wind ${this.seedCount + 1}`, act: () => this.seedCell() });
        if (this.seedPot > 0 && (p.x - 447.5) ** 2 + (p.z - 33.6) ** 2 < 12.25) (this.game as any).interact?.offer({ id: 'stormlab-cashout', x: 447.5, y: 1, z: 33.6, r: 3.5, priority: 4, label: `Cash out - take ${this.seedPot} dollars`, act: () => this.endSeedRun(this.seedPot, 'CASHED OUT') });
      }
    } else {
      const p = this.game.player.position;
      if ((p.x - 458.5) ** 2 + (p.z - 33.2) ** 2 < 20 && !this.exp) {
        (this.game as any).interact?.offer({ id: 'stormlab-seed-start', x: 458.5, y: 1, z: 33.2, r: 4.5, priority: 4, label: `Seed Run - 6 cells, ${PAY.petty} dollars each`, act: () => this.startSeedRun() });
      }
      // briefing + gear offers (kept from the lab's old front desk)
      if ((p.x - 447.5) ** 2 + (p.z - 33.6) ** 2 < 9) {
        (this.game as any).interact?.offer({ id: 'stormlab-briefing', x: 447.5, y: 1, z: 33.6, r: 3, priority: 3, label: 'Briefing - today\'s weather', act: () => {
          const wx: any = (this.game as any).weather;
          this.game.bus.emit('toast', { big: 'BRIEFING', small: `Now: ${wx?.name ?? 'clear'} - seed 6 cells, wind climbs each time` });
        } });
      }
      if ((p.x - 454.2) ** 2 + (p.z - 34) ** 2 < 9) {
        (this.game as any).interact?.offer({ id: 'stormlab-gear', x: 454.2, y: 1, z: 34, r: 3, priority: 3, label: 'Check seeding gear', act: () => {
          this.game.bus.emit('toast', { big: 'GEAR READY', small: this.seedRunning ? `Wind ${this.seedCount} - hold your nerve` : 'Cells charged - the tank is ready' });
        } });
      }
    }
    this.stepTank(dt);
  }

  private stepTank(dt: number) {
    if (this.camFar()) return;
    const wind = this.seedRunning ? this.seedCount : 0;
    for (let i = 0; i < 120; i++) {
      this.tankPos[i * 3 + 1] -= (3 + wind * 1.1) * dt;
      this.tankPos[i * 3] += wind * 0.22 * dt;
      if (this.tankPos[i * 3 + 1] < 0.65) { this.tankPos[i * 3 + 1] = 2.35; this.tankPos[i * 3] = 458.5 + (Math.random() - 0.5) * 2.8; }
      if (this.tankPos[i * 3] > 460.3) this.tankPos[i * 3] = 456.7;
    }
    (this.tankPoints.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const op = this.seedRunning ? 0.95 : 0.55;
    if (op !== this.lastPtsOp) { this.lastPtsOp = op; this.pointsMat.opacity = op; }
    const glow = 0.7 + this.game.gfx.night * 0.5 + this.seedFlash * 3.2 + (this.exp ? 0.8 : 0) + Math.sin(this.game.time * 2.2) * 0.15;
    if (Math.abs(glow - this.lastGlow) > 0.005) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    if (this.shownSeeds !== this.seedCount) {
      this.shownSeeds = this.seedCount;
      for (let i = 0; i < this.cellRings.length; i++) this.cellRings[i].setColor(i < this.seedCount ? 0x3ae07a : 0x33525c);
    }
  }

  busy() { return this.seedRunning; }

  private drawMap(t: number) {
    const g = this.mapCtx; if (!g) return;
    g.fillStyle = '#0a1822'; g.fillRect(0, 0, 512, 320);
    g.strokeStyle = 'rgba(120,220,255,.35)'; g.lineWidth = 1;
    for (let x = 0; x <= 512; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 320); g.stroke(); }
    for (let y = 0; y <= 320; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke(); }
    const wx: any = (this.game as any).weather;
    const rain = wx?.cur?.rain ?? 0, storm = wx?.cur?.storm ?? 0, fog = wx?.cur?.fog ?? 0;
    const blobs: [number, number, number, string][] = [
      [140, 110, 60 + rain * 40, rain > 0.3 ? 'rgba(80,160,255,.45)' : 'rgba(80,160,255,.12)'],
      [360, 200, 50 + storm * 50, storm > 0.3 ? 'rgba(255,200,60,.5)' : 'rgba(255,200,60,.12)'],
      [256, 90, 70 + fog * 30, fog > 0.3 ? 'rgba(200,220,235,.45)' : 'rgba(200,220,235,.1)'],
      [256, 250, 45 + (this.game.time < this.rainUntil ? 40 : 0), this.game.time < this.rainUntil ? 'rgba(80,160,255,.55)' : 'rgba(80,160,255,.1)'],
    ];
    for (const [x, y, r, c] of blobs) { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, c); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#ffd76a'; g.beginPath(); g.arc(256, 160, 7, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#e8fbff'; g.font = 'bold 20px monospace'; g.textAlign = 'left';
    g.fillText(this.exp ? `${this.exp.kind.toUpperCase()} EXPERIMENT` : `WEATHER: ${(wx?.name ?? 'clear').toUpperCase()}`, 14, 28);
    g.font = '16px monospace'; g.fillText(`rain ${rain.toFixed(2)}  storm ${storm.toFixed(2)}  fog ${fog.toFixed(2)}`, 14, 52);
    g.fillText(`t=${this.game.gfx.timeOfDay.toFixed(1)}h`, 14, 74);
    if (this.game.time < this.floodUntil) { g.fillStyle = '#ff6a5a'; g.fillText('!! CHAMBER FLOODING !!', 14, 300); }
    this.mapTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    if (this.camFar()) return;
    const open = this.open();
    if (open !== (this.lastOpen === 1)) { this.lastOpen = open ? 1 : 0; for (const p of this.people) p.model.object.visible = open; }
    for (const p of this.people) {
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.0015;
    }
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (near) {
      for (let i = 0; i < this.needles.length; i++) this.needles[i].rotation.z = Math.sin(t * 0.7 + i * 1.1) * 0.9 + Math.sin(t * 2.3 + i) * 0.15;
      const flood = this.game.time < this.floodUntil;
      const cw = this.chamberWater;
      cw.position.y = FY + 0.75 + (flood ? 0.55 : Math.sin(t * 1.4) * 0.015);
      cw.scale.set(1, flood ? 1.6 : 1 + Math.sin(t * 1.4) * 0.02, 1);
      const ch = this.channelWater;
      ch.position.y = FY + 0.14 + (flood ? 0.3 : Math.sin(t * 1.1) * 0.01);
    }
    this.mapTimer -= dt;
  if (this.mapTimer <= 0 && near) { this.mapTimer = 0.5; this.drawMap(t); }
}

  private startExperiment(c: ConsoleDef) {
    this.exp = { kind: c.kind, left: 90, hits: 0, misses: 0, elapsed: 0, zoneLo: 0.4, zoneHi: 0.58 };
    this.pTitle.textContent = `${c.name} EXPERIMENT`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: `${c.name} RUN`, small: 'Press E in the green zone - 3 hits in 90 s' });
  }

  private newZone() {
    if (!this.exp) return;
    const w = 0.14 + Math.random() * 0.08;
    const lo = 0.15 + Math.random() * (0.7 - w);
    this.exp.zoneLo = lo; this.exp.zoneHi = lo + w;
  }

  private sweepPos(): number {
    if (!this.exp) return 0;
    const ph = (this.exp.elapsed * 0.6) % 2;
    return ph < 1 ? ph : 2 - ph;
  }

  private fireEffect(kind: Kind) {
    if (kind === 'rain') {
      this.rainUntil = this.game.time + 180;
      this.game.bus.emit('toast', { big: 'RAIN CELL FIRED', small: 'District rain for 3 minutes' });
    } else if (kind === 'fog') {
      this.fogUntil = this.game.time + 120;
      this.game.bus.emit('toast', { big: 'FOG BANK RELEASED', small: 'Local fog for 2 minutes' });
    } else {
      try {
        const ok = (this.game as any).lightning?.strikeNow?.();
        if (!ok) { this.game.gfx.wx.flash = 1; this.game.shake += 0.02; }
      } catch { this.game.gfx.wx.flash = 1; }
      this.game.bus.emit('toast', { big: 'LIGHTNING RIG FIRED', small: 'Bolt on a nearby tower - never near you' });
    }
  }

  private endExperiment(ok: boolean, flooded: boolean) {
    this.panel.style.display = 'none';
    this.hint.style.opacity = '0';
    if (flooded) this.floodUntil = this.game.time + 20;
    if (ok && this.exp) {
      const pay = 200 + Math.floor(Math.random() * 251);
      this.game.bus.emit('cash', { amount: pay, reason: 'storm lab research grant' });
      this.game.bus.emit('toast', { big: 'EXPERIMENT SUCCESS', small: `3 clean runs - research grant: ${pay} dollars` });
    } else if (flooded) {
      this.game.bus.emit('toast', { big: 'CHAMBER FLOODED', small: 'Three misses - the test chamber floods, no grant' });
    } else if (this.exp && this.exp.hits > 0) {
      this.game.bus.emit('toast', { big: 'EXPERIMENT ENDED', small: `Only ${this.exp.hits}/3 runs scored - no grant` });
    }
    this.exp = null;
  }

  private stepRainFog(dt: number, pd: number) {
    if (this.camFar()) return;
    const rainOn = this.game.time < this.rainUntil && pd < 600;
    const fogOn = this.game.time < this.fogUntil && pd < 600;
    if (rainOn) { this.game.gfx.wx.rain = Math.min(1, this.game.gfx.wx.rain + 0.55); this.game.gfx.wx.fog = Math.min(1, this.game.gfx.wx.fog + 0.15); }
    if (fogOn) this.game.gfx.wx.fog = Math.min(1, this.game.gfx.wx.fog + 0.7);
    if (rainOn !== this.lastRainVis) { this.lastRainVis = rainOn; this.rainPoints.visible = rainOn; }
    if (rainOn) {
      for (let i = 0; i < 240; i++) {
        this.rainPos[i * 3 + 1] -= this.rainVel[i] * dt;
        if (this.rainPos[i * 3 + 1] < 0.2) {
          this.rainPos[i * 3] = CX + (Math.random() - 0.5) * 90;
          this.rainPos[i * 3 + 1] = 16 + Math.random() * 2;
          this.rainPos[i * 3 + 2] = CZ + (Math.random() - 0.5) * 90;
        }
      }
      (this.rainPoints.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
    if (fogOn !== this.lastFogVis) { this.lastFogVis = fogOn; this.fogMesh.visible = fogOn; }
    if (fogOn) {
      for (let i = 0; i < 24; i++) {
        const a = i * 2.4 + this.game.time * 0.12, rad = 10 + (i % 5) * 7;
        this.dummy.position.set(CX + Math.cos(a) * rad, 1.5 + Math.sin(this.game.time * 0.4 + i) * 0.8, CZ + Math.sin(a) * rad * 0.7);
        this.dummy.scale.setScalar(6 + Math.sin(this.game.time * 0.3 + i * 1.7) * 2);
        this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix();
        this.fogMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.fogMesh.instanceMatrix.needsUpdate = true;
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (pd < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#27d8e8' });
    // Front hides only past 200 m from the camera, and never within 60 m of the camera or the player's ride.
    const cam = this.game.gfx.camera.position;
    const ridePos = ((this.game.player.vehicle ?? (this.game as any).flying) as { position?: THREE.Vector3 } | undefined)?.position;
    const showFront = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 <= 200 * 200 || pd <= 60 || (ridePos ? (ridePos.x - CX) ** 2 + (ridePos.z - CZ) ** 2 <= 60 * 60 : false);
    if (showFront !== this.lastFrontVis) { this.lastFrontVis = showFront; this.frontGroup.visible = showFront; }
    this.updateSeed(dt, pd);
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    this.stepRainFog(dt, pd);
    if (this.exp) {
      if (pd > 600 || this.game.player.vehicle || !this.open()) { this.endExperiment(false, false); return; }
      this.exp.elapsed += dt; this.exp.left -= dt;
      if (this.exp.left <= 0) { this.endExperiment(false, false); return; }
      const pos = this.sweepPos();
      this.pFill.style.width = `${(pos * 100).toFixed(1)}%`;
      this.pZone.style.left = `${(this.exp.zoneLo * 100).toFixed(1)}%`;
      this.pZone.style.width = `${((this.exp.zoneHi - this.exp.zoneLo) * 100).toFixed(1)}%`;
      const body = `${this.exp.kind.toUpperCase()} - hits ${this.exp.hits}/3 - misses ${this.exp.misses}/3 - ${Math.ceil(this.exp.left)} s - E in the green`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      const nearConsole = this.consoles.some((c) => c.kind === this.exp!.kind && this.dist(c.x, c.z + c.front) < 2.6);
      if (this.game.input.pressed('KeyE') && nearConsole) {
        if (pos >= this.exp.zoneLo && pos <= this.exp.zoneHi) {
          this.exp.hits++; this.fireEffect(this.exp.kind); this.newZone();
          if (this.exp.hits >= 3) { this.endExperiment(true, false); return; }
        } else {
          this.exp.misses++;
          this.game.bus.emit('toast', { big: 'MISS', small: `The sweep was at ${Math.round(pos * 100)}% - wait for the green` });
          if (this.exp.misses >= 3) { this.endExperiment(false, true); return; }
        }
      }
      this.hint.style.opacity = '0';
      return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE STORM LAB - CLOSED (08:00-18:00)';
      this.hint.style.opacity = pd < 60 ? '1' : '0';
      return;
    }
    const near = this.consoles.find((c) => this.dist(c.x, c.z + c.front) < 2.6);
    const nearMap = !near && this.dist(this.X(-8.4), CZ) < 2.6;
    if (near) {
      this.hint.textContent = `E - Run ${near.name} experiment (90 s, 3 hits, 200-450 dollars)`;
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startExperiment(near);
    } else if (nearMap) {
      this.hint.textContent = 'E - Check the weather map';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        const wx: any = (this.game as any).weather;
        this.game.bus.emit('toast', { big: 'WEATHER MAP', small: `Now: ${wx?.name ?? 'clear'} - rain ${wx?.cur?.rain ?? 0} - fog ${wx?.cur?.fog ?? 0}` });
        this.drawMap(this.game.time);
      }
    } else {
      this.hint.style.opacity = '0';
    }
  }

  dispose() {
    this.disposed = true;
    if (this.seedRunning) this.endSeedRun(0, 'LAB CLOSED');
    this.game.gfx.scene.remove(this.frontGroup);
    this.frontGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(o as any).userData?.prop) { m.geometry.dispose(); }
    });
    this.tankPoints.geometry.dispose(); this.rainPoints.geometry.dispose(); this.fogMesh.geometry.dispose();
    this.pointsMat.dispose(); this.glowMat.dispose(); this.mapMat.dispose(); this.signMat.dispose();
    for (const r of this.cellRings) r.remove(); this.cellRings.length = 0;
    this.hud?.remove();
    delete (this.game as any).stormLab;
  }
}
