/**
 * S52 — Harbour Sailing School: 18 x 12 m walk-in school at block centre (369, 287),
 * south door at (369, 295) facing +z. Room / INTERIORS pattern (id 'sailingschool'):
 * 8 instanced dinghies on west-wall racks, chart table, tide chart, life-vest
 * cubbies, rescue-ring wall, instructor + 5 pupils. DO: E at a rack rents a dinghy
 * for 15 dollars / 10 min and hands a real 'row' Boat (BOAT_DEFS) to the existing
 * Boats controller (game.boats.enter) for the 3-buoy course at (330,560),
 * (369,600), (408,560); all 3 in 5 min pays 200 dollars. Steep heel held 3 s
 * capsizes the rental. Wind gusts every 20 s heel the hull and help downwind.
 * Open 08:00-19:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Boat, BOAT_DEFS, SEA_Y, waterHeight } from '../entities/Boat';
import { PAY as PAY_T } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';

const CX = 369, CZ = 287;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a42, WOOD2 = 0x7d5432, DARK = 0x22262c, TEAL = 0x14a8a0, CORAL = 0xff5a3a, SKY = 0x7fd8e8;
const RENT_PRICE = 15, RENT_TIME = 600, COURSE_TIME = 300, PAY = 200;
const SAND_Z = 508;
const BUOYS: [number, number][] = [[330, 612], [366, 604], [400, 612]];
const HULL_COLS = [0xe9e4d6, 0xff5a3a, 0x35c1c9, 0xffd23f, 0x2a6f5a, 0xf15bb5, 0x2f4a6d, 0x7ad37a];
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3(), _q = new THREE.Quaternion();

interface Person { model: CharacterModel; phase: number; kind: 'instructor' | 'pupil'; }

export class RoomSailingSchool implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private disposed = false;
  private room!: Room;
  private rootGroup = new THREE.Group();
  private extGroup = new THREE.Group();
  private flagMat!: THREE.MeshStandardMaterial;
  private flagGeo!: THREE.PlaneGeometry;
  private flag!: THREE.Mesh;
  private flagYaw = 0;
  private flagT = 0;
  private streaming = true;
  private points!: THREE.Points;
  private pointPos!: Float32Array;
  private leg = 0; private legLeft = 0; private legNext = 0; private legLuffHit = false;
  private slipPos = { x: CX, z: CZ + 8.5 };
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private pupils: CharacterModel[] = [];
  private racks: { x: number; z: number }[] = [];
  private chartPos = { x: CX + 6.4, z: CZ + 3.6 };
  private rentalUntil = -1;
  private course = 0; // 0 idle, 1 sailing, 2 done
  private courseLeft = 0;
  private visited = new Set<number>();
  private boat: Boat | null = null;
  private heelT = 0;
  private windDir = 0.7; // radians, direction wind blows toward
  private windStr = 0.8;
  private windTimer = 0;
  private buoyMesh!: THREE.InstancedMesh;
  private buoyDummy = new THREE.Object3D();
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private lastTitle = ''; private lastHint = ''; private lastHintOp = '';
  private lastFill = ''; private lastFillBg = false;
  private setHint(s: string, op: string) { if (s !== this.lastHint) { this.lastHint = s; this.hint.textContent = s; } if (op !== this.lastHintOp) { this.lastHintOp = op; this.hint.style.opacity = op; } }
  private setFill(pct: number, hot: boolean) { const w = `${Math.round(pct)}%`; if (w !== this.lastFill) { this.lastFill = w; this.pFill.style.width = w; } if (hot !== this.lastFillBg) { this.lastFillBg = hot; this.pFill.style.background = hot ? '#ff5a3a' : 'linear-gradient(90deg,#14a8a0,#ffd23f)'; } }

  constructor(private game: Game) {
    (game as any).sailingschool = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,28,32,.92);border:1px solid #14a8a0;border-radius:10px;padding:12px 16px;color:#dffaff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(20,168,160,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fd8e8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#14a8a0,#ffd23f)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0a2226;border:1px solid #14a8a0;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  busy() { return this.leg === 1 || this.course === 1; }
  debug() {
    return {
      active: this.open() || this.leg === 1, visible: this.visible, x: CX, z: CZ,
      boats: this.boat ? 1 : 0, course: this.course, visited: this.visited.size,
      courseLeft: Math.round(this.courseLeft), wind: +this.windDir.toFixed(2),
      windStr: +this.windStr.toFixed(2), heel: +(this.heelT).toFixed(2),
      rental: this.game.time < this.rentalUntil, pupils: this.pupils.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      leg: this.leg, legNext: this.legNext, legLeft: Math.round(this.legLeft), streaming: this.streaming,
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = this.rootGroup; root.name = 'sailing-school-root'; this.game.gfx.scene.add(root);
    const r = new Room('Sailingschool', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD : WOOD2, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x5aa8a0);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x4a90a0); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * 5.75), FY, this.Z(HD), 6.5, H, 0.15, 0x5aa8a0); r.solid(this.X(s * 5.75), FY, this.Z(HD), 3.25, H / 2, 0.08); }
    k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, 0x5aa8a0);
    r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    for (const u of [-5.5, 5.5]) {
      k.box(this.X(u), FY, this.Z(-HD), 3.2, 1.05, 0.16, 0x3d7a84);
      k.box(this.X(u), FY + 2.55, this.Z(-HD), 3.2, H - 2.55, 0.16, 0x3d7a84);
      k.box(this.X(u), FY + 1.05, this.Z(-HD - 0.05), 3.2, 0.05, 0.05, SKY, 0, 1.4);
      r.window(this.X(u), FY + 1.8, this.Z(-HD), 0, -1, 1.6);
      pane(r.ext, this.X(u), FY + 1.05, this.Z(-HD), 3.2, 1.5, 0.03, 'sail-glass');
      r.impostor(glowPanel(this.X(u), FY + 1.05, this.Z(-HD - 0.25), 3.2, 1.5, 0.02, 0x7fd8e8, 'sail-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-7, -3, 1, 5, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, DARK, 3.4);
    // 4 dinghy racks on the west wall, 8 instanced hulls (hull + mast + sail lump)
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      this.racks.push({ x: this.X(-8.3), z });
      k.box(this.X(-8.7), FY, z, 0.35, 1.5, 2.0, WOOD2);
      k.box(this.X(-8.7), FY + 1.5, z, 0.35, 0.08, 2.0, WOOD);
      k.box(this.X(-8.55), FY + 0.35, z - 0.85, 0.12, 0.7, 0.12, DARK);
      k.box(this.X(-8.55), FY + 0.35, z + 0.85, 0.12, 0.7, 0.12, DARK);
      r.solid(this.X(-8.7), FY, z, 0.2, 0.75, 1.0);
    }
    const hulls = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.35, 3.6), mats.std({ roughness: 0.5 }), 8);
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      const rack = this.racks[i >> 1], off = i % 2 ? 0.3 : -0.3;
      dummy.position.set(rack.x + off, FY + 1.05, rack.z + (i % 2 ? 0.2 : -0.2));
      dummy.rotation.set(0, 0.1 * (i % 2 ? 1 : -1), 0.06); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      hulls.setMatrixAt(i, dummy.matrix); hulls.setColorAt(i, col.setHex(HULL_COLS[i]));
      r.look(rack.x + 1.1, FY, rack.z, Math.PI / 2);
    }
    hulls.name = 'sail-dinghies'; hulls.instanceMatrix.needsUpdate = true;
    if (hulls.instanceColor) hulls.instanceColor.needsUpdate = true;
    r.group.add(hulls);
    // masts + sails as merged kit bits beside each hull
    for (let i = 0; i < 8; i++) {
      const rack = this.racks[i >> 1], off = i % 2 ? 0.3 : -0.3;
      k.box(rack.x + off, FY + 1.2, rack.z + (i % 2 ? 0.2 : -0.2), 0.05, 2.2, 0.05, DARK);
      k.box(rack.x + off - 0.35, FY + 2.3, rack.z + (i % 2 ? 0.2 : -0.2), 0.7, 1.1, 0.03, 0xf4f0e0, 0, 1.1);
    }
    // life-vest cubbies on the east wall
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.5 + i * 1.8);
      k.box(this.X(8.6), FY, z, 0.5, 1.9, 1.5, WOOD);
      k.box(this.X(8.6), FY + 1.9, z, 0.55, 0.06, 1.55, WOOD2);
      k.box(this.X(8.3), FY + 0.35, z, 0.2, 0.9, 0.7, [0x1a2a3a, 0x2a4a2a, 0x3a2a4a, 0x1a3a3a, 0x4a3a1a, 0x2a2a4a][i]);
      k.box(this.X(8.3), FY + 1.3, z, 0.2, 0.45, 0.7, [0xff5a3a, 0xffd23f, 0x35c1c9, 0xf15bb5, 0x7ad37a, 0xffe9c8][i]);
      r.solid(this.X(8.6), FY, z, 0.28, 0.95, 0.75);
      r.look(this.X(8.3), FY, z, -Math.PI / 2);
    }
    // rescue-ring wall + tide chart on the north wall
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.09, 8, 14), mats.std({ color: i % 2 ? 0xffffff : CORAL, roughness: 0.6 }));
      ring.position.set(this.X(1.2 + i * 0.95), FY + 1.7, this.Z(-5.7)); ring.name = 'sail-ring-buoy';
      r.group.add(ring);
    }
    const chart = canvasTex(512, 384, (g) => {
      g.fillStyle = '#f4ecd8'; g.fillRect(0, 0, 512, 384);
      g.strokeStyle = '#14a8a0'; g.lineWidth = 3;
      for (let r = 0; r < 5; r++) { g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, 60 + r * 55 + Math.sin(x * 0.05 + r) * 14); g.stroke(); }
      g.fillStyle = '#1a4a5a'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('TIDE CHART', 256, 40);
      g.font = 'bold 22px Rajdhani, sans-serif'; g.fillStyle = '#ff5a3a';
      g.fillText('HIGH 06:40  ·  LOW 13:10', 256, 350);
    });
    const chartMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.95), mats.std({ map: chart, roughness: 0.8 }));
    chartMesh.position.set(this.X(4.5), FY + 2.0, this.Z(-5.85)); chartMesh.name = 'sail-tide-chart';
    r.group.add(chartMesh);
    // chart table (south-east)
    const rx = this.chartPos.x, rz = this.chartPos.z;
    k.box(rx, FY, rz, 3.4, 0.85, 0.9, WOOD);
    k.box(rx, FY + 0.85, rz, 3.6, 0.07, 1.0, WOOD2);
    k.box(rx - 1.1, FY + 0.92, rz, 1.1, 0.03, 0.7, 0xe8e0c8, 0, 1.0);
    k.box(rx + 0.8, FY + 0.92, rz, 0.5, 0.35, 0.45, 0x1a6a9a);
    k.lump(rx + 0.8, FY + 1.27, rz, 0.24, 0.08, 0.2, 0x7fe8ff, 0, 1.6);
    k.box(rx + 1.4, FY + 0.92, rz, 0.12, 0.22, 0.12, CORAL, 0, 1.4);
    r.solid(rx, FY, rz, 1.7, 0.45, 0.45);
    r.look(rx, FY, rz - 1.3, Math.PI);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-6.5 + i * 1.1);
      k.box(x, FY, this.Z(5.6), 1.0, 1.9, 0.45, [TEAL, CORAL, 0x35c1c9, 0xffd23f][i]);
      r.solid(x, FY, this.Z(5.6), 0.5, 0.95, 0.24);
    }
    k.box(this.X(-4.6), FY, this.Z(5.3), 2.6, 0.4, 0.5, WOOD);
    k.box(this.X(-4.6), FY + 0.4, this.Z(5.3), 2.7, 0.1, 0.55, 0xe8d9b0);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: rx, y: FY, z: rz - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Sailingschool@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x5aa8a0, false, 1);
    ex.flush(r.ext, 'sailingschool-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#06222a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#14a8a0'; g.shadowBlur = 18; g.fillStyle = '#d8fbff'; g.fillText('HARBOR SAILING SCHOOL', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(HD) + 0.14); sign.name = 'sailingschool-sign';
    r.ext.add(sign);
    // Palm Flats slipway front: one merged stucco front + deck + coral booms (vertex colours, one shared material)
    this.extGroup.name = 'sailing-school-slipway'; this.game.gfx.scene.add(this.extGroup);
    {
      const parts: THREE.BufferGeometry[] = [], cols: number[] = [];
      const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, c: number, ry = 0) => {
        const g = geo.toNonIndexed(); if (ry) g.rotateY(ry); g.translate(x, y, z);
        const n = g.attributes.position.count; for (let i = 0; i < n; i++) cols.push(c); parts.push(g);
      };
      push(new THREE.BoxGeometry(16, 1.6, 0.5), CX, FY + 0.8, CZ + 6.4, 0xf2e3c2); // stucco front
      push(new THREE.BoxGeometry(16, 0.35, 0.35), CX, FY + 1.75, CZ + 6.4, 0xff5a3a); // coral boom rail
      push(new THREE.BoxGeometry(13, 0.35, 3.4), CX, FY + 0.18, CZ + 8.6, 0x8a6a4a); // slipway deck
      push(new THREE.BoxGeometry(0.4, 1.4, 0.4), CX - 7.8, FY + 0.7, CZ + 6.4, 0x5a4632);
      push(new THREE.BoxGeometry(0.4, 1.4, 0.4), CX + 7.8, FY + 0.7, CZ + 6.4, 0x5a4632);
      const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (merged) {
        const pos = merged.attributes.position; const arr = new Float32Array(pos.count * 3); const col = new THREE.Color();
        for (let i = 0; i < pos.count; i++) { col.setHex(cols[i]); arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
        merged.setAttribute('color', new THREE.BufferAttribute(arr, 3));
        const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
        mesh.name = 'sail-slipway-front'; mesh.castShadow = false; mesh.receiveShadow = true;
        this.extGroup.add(mesh);
      }
    }
    props.add(this.extGroup, 'neon', { x: CX, y: 4.4, z: CZ + 6.9, text: 'SAILING', color: 0x35e0ff });
    props.add(this.extGroup, 'lamp', { x: CX - 6.5, z: CZ + 7.2, color: 0xffd23f });
    props.add(this.extGroup, 'desk', { x: CX - 4.2, z: CZ + 7.4, rotY: 0.2, text: 'WIND LEG', color: 0x14a8a0 });
    props.add(this.extGroup, 'stall', { x: CX + 5.2, z: CZ + 7.4, rotY: -0.15, text: 'DINGHIES', color: 0xff5a3a });
    props.add(this.extGroup, 'barrels', { x: CX + 6.8, z: CZ + 8.6, color: 0x2a6f5a });
    props.add(this.extGroup, 'floodlight', { x: CX - 7.6, z: CZ + 8.8, rotY: Math.PI, color: 0xffe9a8 });
    // wind flag on a pole at the slipway: streams or luffs every 5 s
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 5.2, 8), mats.std({ color: 0x3a4a52, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX + 3.4, FY + 2.6, CZ + 7.8); pole.name = 'wind-flag-pole'; this.extGroup.add(pole);
    this.flagMat = mats.unique({ color: 0xff5a3a, roughness: 0.7, side: THREE.DoubleSide });
    this.flagGeo = new THREE.PlaneGeometry(2.3, 1.05, 8, 2); this.flagGeo.translate(1.15, 0, 0);
    this.flag = new THREE.Mesh(this.flagGeo, this.flagMat); this.flag.name = 'wind-flag';
    this.flag.position.set(CX + 3.4, FY + 4.9, CZ + 7.8); this.extGroup.add(this.flag);
    // one Points water pool around the buoy course, bobbing in update()
    const N = 320; this.pointPos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { this.pointPos[i * 3] = 328 + Math.random() * 74; this.pointPos[i * 3 + 1] = 0.1; this.pointPos[i * 3 + 2] = 598 + Math.random() * 22; }
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(this.pointPos, 3));
    this.points = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0x9fe8f0, size: 0.7, transparent: true, opacity: 0.55, depthWrite: false }));
    this.points.name = 'sailing-water-pool'; this.points.frustumCulled = false; this.extGroup.add(this.points);
    // 3 course buoys, one InstancedMesh, bobbing on the water
    this.buoyMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.55, 0.7, 1.0, 10), mats.std({ roughness: 0.5 }), BUOYS.length);
    this.buoyMesh.name = 'sailing-buoys'; this.buoyMesh.frustumCulled = false;
    const bc = new THREE.Color();
    BUOYS.forEach(([x, z], i) => this.buoyMesh.setColorAt(i, bc.setHex([0xff5a3a, 0xffd23f, 0x35c1c9][i])));
    if (this.buoyMesh.instanceColor) this.buoyMesh.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.buoyMesh);
    this.updateBuoys();
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.chartPos.x + 0.2, this.chartPos.z - 1.2, Math.PI, 'idle', 'instructor');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(-1.5), Math.PI / 2, 'idle', 'instructor');
    this.person(MODELS.man, false, this.X(-6.8), this.Z(-3.8), Math.PI / 2, 'walk', 'pupil');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(1.2), Math.PI / 2, 'walk', 'pupil');
    this.person(MODELS.man, false, this.X(2), this.Z(2), 0.4, 'idle', 'pupil');
    this.person(MODELS.woman, true, this.X(3.2), this.Z(-2), -0.5, 'idle', 'pupil');
    this.pupils = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'instructor') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.35 + (p.phase > 2 ? Math.PI / 2 : Math.PI);
      else o.position.y = FY + Math.abs(Math.sin(t * 4 + p.phase)) * 0.025;
    }
  }

  private startWindLeg() {
    if (this.leg === 1 || this.course === 1 || this.boat) { this.game.bus.emit('toast', { big: 'WIND LEG', small: 'A boat is already out - finish it first' }); return; }
    const sys = (this.game as any).boats;
    const def = BOAT_DEFS.find((d) => d.id === 'row');
    const spot = def && sys ? this.waterSpot() : null;
    if (!def || !sys || !spot) { this.game.bus.emit('toast', { big: 'NO DINGHIES', small: 'The boats are out on the water' }); return; }
    if (!charge(this.game, PAY_T.petty, 'wind leg entry')) { this.game.bus.emit('toast', { big: 'WIND LEG', small: `Entry is ${PAY_T.petty} dollars` }); return; }
    const b = new Boat(this.game, def, spot, Math.PI);
    b.moored = false; sys.boats.push(b); this.boat = b;
    this.leg = 1; this.legNext = 0; this.legLeft = 120; this.legLuffHit = false;
    this.course = 1; this.courseLeft = 120; this.visited.clear(); this.heelT = 0;
    this.panel.style.display = 'block';
    this.showPanel('WIND LEG', `Round buoy 1 of 3 while the flag streams - ${PAY_T.job} dollars for 3 clean legs`);
    this.game.bus.emit('toast', { big: 'WIND LEG STARTED', small: 'F near the dinghy to board - watch the flag' });
    this.game.bus.emit('mission', { kind: 'start', id: 'wind-leg', text: 'Wind Leg: round 3 buoys in clean wind' });
  }

  private endLeg(paid: boolean) {
    this.leg = 0; this.legNext = 0; this.legLuffHit = false;
    const b = this.boat;
    if (b && (this.game as any).boating === b) { try { (this.game as any).boats?.exit?.(true); } catch { /* keep going */ } }
    if (b) {
      const sys = (this.game as any).boats;
      if (sys) { const i = sys.boats.indexOf(b); if (i >= 0) sys.boats.splice(i, 1); }
      try { b.dispose(); } catch { /* already gone */ }
    }
    this.boat = null; this.course = 0; this.visited.clear(); this.heelT = 0; this.rentalUntil = -1;
    this.panel.style.display = 'none'; this.lastBody = '';
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY_T.job, reason: 'wind leg' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wind-leg' });
      this.game.bus.emit('toast', { big: 'WIND LEG BANKED!', small: `3 clean legs - +${PAY_T.job} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wind-leg' });
      this.game.bus.emit('toast', { big: 'WIND LEG OVER', small: 'Time up - the dinghy is back on the rack' });
    }
  }

  private updateFlagAndPoints(dt: number) {
    this.flagT += dt;
    const streaming = Math.floor(this.flagT / 5) % 2 === 0;
    if (streaming !== this.streaming) { this.streaming = streaming; this.legLuffHit = false; }
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const want = w && (w.x || w.z) ? Math.atan2(w.x, w.z) : this.windDir;
    let d = want - this.flagYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    this.flagYaw += d * Math.min(1, dt * 2);
    if (this.flag) {
      this.flag.rotation.y = this.flagYaw;
      const pos = this.flagGeo.attributes.position; const t = this.game.time;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i); const u = x / 2.3; const baseY = 0.525 - Math.floor(i / 9) * 0.525;
        if (this.streaming) { pos.setZ(i, Math.sin(x * 2.4 - t * 6) * 0.09 * u); pos.setY(i, baseY + Math.sin(t * 2 + u * 2) * 0.03 * u); }
        else { pos.setZ(i, Math.sin(x * 3.1 - t * 3.5) * 0.28 * u - 0.02); pos.setY(i, baseY + Math.sin(t * 3.5 + u * 3) * 0.12 * u - 0.38 * u * u); }
      }
      pos.needsUpdate = true;
    }
    const p = this.points; if (!p) return;
    const attr = p.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < attr.count; i++) attr.setY(i, 0.1 + Math.sin(this.game.time * 1.6 + i * 1.7) * 0.12);
    attr.needsUpdate = true;
  }

  private waterSpot(): THREE.Vector3 | null {
    for (let z = 540; z < 640; z += 3) {
      if (this.game.city.isWater(CX, z) && SEA_Y - this.game.city.heightAt(CX, z) >= 1.6) return new THREE.Vector3(CX, SEA_Y, z);
    }
    return null;
  }

  private rent() {
    if (this.game.player.cash < RENT_PRICE) { this.game.bus.emit('toast', { big: 'SAILING SCHOOL', small: `Dinghy rental is ${RENT_PRICE} dollars` }); return; }
    const sys = (this.game as any).boats;
    const def = BOAT_DEFS.find((d) => d.id === 'row');
    if (!sys || !def) { this.game.bus.emit('toast', { big: 'NO DINGHIES', small: 'The boats are out on the water' }); return; }
    if (this.boat) { this.game.bus.emit('toast', { big: 'ALREADY RENTED', small: 'Finish the course or let the rental lapse' }); return; }
    const spot = this.waterSpot();
    if (!spot) { this.game.bus.emit('toast', { big: 'NO OPEN WATER', small: 'The beach is too shallow today' }); return; }
    this.game.bus.emit('cash', { amount: -RENT_PRICE, reason: 'dinghy rental' });
    this.rentalUntil = this.game.time + RENT_TIME;
    const b = new Boat(this.game, def, spot, Math.PI); // face north toward the school / course
    b.moored = false;
    sys.boats.push(b);
    this.boat = b;
    this.course = 1; this.courseLeft = COURSE_TIME; this.visited.clear(); this.heelT = 0;
    this.panel.style.display = 'block';
    this.showPanel('3-BUOY COURSE', 'Board the dinghy with F - sail all 3 buoys in 5 min for 200 dollars');
    this.game.bus.emit('toast', { big: 'DINGHY UP', small: 'F near the dinghy to board - W/S sail, A/D steer' });
  }

  private showPanel(title: string, body: string) {
    if (title !== this.lastTitle) { this.lastTitle = title; this.pTitle.textContent = title; }
    this.lastBody = body; this.pBody.textContent = body;
    this.pMark.style.display = 'none';
    this.panel.style.display = 'block';
  }

  private windText() {
    const deg = Math.round(((this.windDir * 180 / Math.PI) % 360 + 360) % 360);
    return `Wind ${deg} deg, gusts ${this.windStr.toFixed(1)} - heel into a beam reach, not a broadside`;
  }

  private endCourse(capsized: boolean) {
    if (this.leg === 1) { this.leg = 0; this.legNext = 0; }
    const b = this.boat;
    if (b && (this.game as any).boating === b) { try { (this.game as any).boats?.exit?.(true); } catch { /* keep going */ } }
    if (b) {
      const sys = (this.game as any).boats;
      if (sys) { const i = sys.boats.indexOf(b); if (i >= 0) sys.boats.splice(i, 1); }
      try { b.dispose(); } catch { /* already gone */ }
    }
    this.boat = null; this.course = 0; this.visited.clear(); this.heelT = 0; this.rentalUntil = -1;
    this.panel.style.display = 'none'; this.lastBody = '';
    if (capsized) {
      this.game.player.teleport(new THREE.Vector3(CX, FY, SAND_Z));
      this.game.bus.emit('toast', { big: 'CAPSIZED!', small: 'Rental lost - mind the heel on gusts' });
    } else {
      this.game.bus.emit('toast', { big: 'COURSE OVER', small: 'Time up - the dinghy is back on the rack' });
    }
  }

  private updateBuoys() {
    const t = this.game.time;
    BUOYS.forEach(([x, z], i) => {
      const y = waterHeight(x, z, t);
      this.buoyDummy.position.set(x, y + 0.15 + Math.sin(t * 1.3 + i * 2.1) * 0.08, z);
      this.buoyDummy.rotation.set(Math.sin(t * 1.1 + i) * 0.08, i * 1.2, Math.cos(t * 0.9 + i * 1.7) * 0.08);
      this.buoyDummy.scale.setScalar(this.visited.has(i) || (this.leg === 1 && i < this.legNext) ? 0.75 : 1);
      this.buoyDummy.updateMatrix();
      this.buoyMesh.setMatrixAt(i, this.buoyDummy.matrix);
    });
    this.buoyMesh.instanceMatrix.needsUpdate = true;
  }

  // wind pressure on the rented hull: heel torque + downwind push (runs after Boats.fixedUpdate)
  fixedUpdate(dt: number) {
    const b = this.boat;
    if (!b || this.course !== 1 || b.driver !== 'player') return;
    this.windTimer -= dt;
    if (this.windTimer <= 0) {
      this.windTimer = 20;
      this.windDir = Math.random() * Math.PI * 2;
      this.windStr = 0.5 + Math.random() * 0.9;
    }
    const r = b.body.rotation();
    _q.set(r.x, r.y, r.z, r.w);
    _fwd.set(0, 0, 1).applyQuaternion(_q);
    _right.set(1, 0, 0).applyQuaternion(_q);
    _up.set(0, 1, 0).applyQuaternion(_q);
    const wx = Math.sin(this.windDir), wz = Math.cos(this.windDir);
    const lat = wx * _right.x + wz * _right.z;
    const fwdWind = wx * _fwd.x + wz * _fwd.z;
    const m = b.def.mass;
    // heel toward the wind side; self-righting in Boat.fixedUpdate resists it
    b.body.addTorque({ x: _fwd.x * lat * this.windStr * 18 * m, y: 0, z: _fwd.z * lat * this.windStr * 18 * m }, true);
    if (fwdWind > 0.3 && Math.abs(b.speed) > 1) b.body.addForce({ x: _fwd.x * m * 2.2 * fwdWind * this.windStr, y: 0, z: _fwd.z * m * 2.2 * fwdWind * this.windStr }, true);
    if (_up.y < 0.76) {
      this.heelT += dt;
      if (this.heelT >= 3) this.endCourse(true);
    } else this.heelT = Math.max(0, this.heelT - dt * 2);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#14a8a0' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    // course bookkeeping (works even if the player steps away)
    if (this.course === 1) {
      const sailing = this.boat && (this.game as any).boating === this.boat;
      this.courseLeft -= dt;
      if (this.leg === 1) {
        this.legLeft -= dt;
        if (this.boat && sailing) {
          const b = BUOYS[this.legNext];
          const near = Math.hypot(this.boat.position.x - b[0], this.boat.position.z - b[1]) < 6;
          if (near && this.streaming) {
            this.legNext++; this.visited.add(this.legNext - 1); this.legLuffHit = false; this.game.shake += 0.02;
            this.game.bus.emit('toast', { big: `WIND LEG ${this.legNext} OF 3`, small: this.legNext === 3 ? 'Clean legs - banking!' : 'Next buoy - only in a streaming flag' });
            if (this.legNext === 3) { this.endLeg(true); }
          } else if (near && !this.streaming && !this.legLuffHit) {
            this.legLuffHit = true;
            this.game.bus.emit('toast', { big: 'FLAG LUFFED', small: 'That buoy does not count - wait for the flag to stream' });
          } else if (!near) this.legLuffHit = false;
          if (this.leg === 1) {
            this.game.frameBlips.push({ x: b[0], z: b[1], color: this.streaming ? '#3cdc5a' : '#ff5a3a' });
            const body = `WIND LEG buoy ${this.legNext + 1}/3 - ${Math.max(0, Math.ceil(this.legLeft))} s - flag ${this.streaming ? 'STREAMING' : 'LUFFED'}`;
            if (body !== this.lastBody) this.showPanel('WIND LEG', body);
            this.setFill(Math.max(0, Math.min(100, this.legLeft / 120 * 100)), !this.streaming);
          }
        } else if (this.leg === 1) {
          const body = `WIND LEG - ${Math.max(0, Math.ceil(this.legLeft))} s left - board the dinghy with F`;
          if (body !== this.lastBody) this.showPanel('WIND LEG', body);
          this.setFill(Math.max(0, Math.min(100, this.legLeft / 120 * 100)), false);
        }
        if (this.leg === 1 && this.legLeft <= 0) this.endLeg(false);
      } else if (this.boat && sailing) {
        for (let i = 0; i < BUOYS.length; i++) {
          if (this.visited.has(i)) continue;
          if (Math.hypot(this.boat.position.x - BUOYS[i][0], this.boat.position.z - BUOYS[i][1]) < 6) {
            this.visited.add(i);
            this.game.shake += 0.02;
            this.game.bus.emit('toast', { big: `BUOY ${this.visited.size} OF 3`, small: this.visited.size === 3 ? 'Course complete!' : 'Next buoy - follow the blips' });
            if (this.visited.size === 3) {
              this.course = 2;
              this.game.bus.emit('cash', { amount: PAY, reason: 'sailing course' });
              this.game.bus.emit('toast', { big: 'COURSE COMPLETE!', small: `All 3 buoys - +${PAY} dollars` });
              this.endCourse(false);
            }
          }
        }
        if (this.course === 1) for (let i = 0; i < BUOYS.length; i++) if (!this.visited.has(i)) this.game.frameBlips.push({ x: BUOYS[i][0], z: BUOYS[i][1], color: '#ffd23f' });
        const body = `BUOYS ${this.visited.size}/3 - ${Math.max(0, Math.ceil(this.courseLeft))} s left - ${this.windText()}`;
        if (body !== this.lastBody) this.showPanel('SAILING THE COURSE', body);
        this.setFill(Math.max(0, Math.min(100, this.courseLeft / COURSE_TIME * 100)), this.heelT > 0);
      } else if (this.course === 1) {
        const body = `BUOYS ${this.visited.size}/3 - ${Math.max(0, Math.ceil(this.courseLeft))} s left - board the dinghy with F`;
        if (body !== this.lastBody) this.showPanel('SAILING THE COURSE', body);
        this.setFill(Math.max(0, Math.min(100, this.courseLeft / COURSE_TIME * 100)), false);
      }
      if (this.leg !== 1 && this.course === 1 && (this.courseLeft <= 0 || this.game.time > this.rentalUntil)) this.endCourse(false);
    }
    if (Math.hypot(p.x - CX, p.z - CZ) < 300 || this.leg === 1 || Math.hypot(p.x - 365, p.z - 607) < 600) this.updateFlagAndPoints(dt);
    if (Math.hypot(p.x - 369, p.z - 560) < 650 || this.course === 1) this.updateBuoys();
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || this.course === 1) { if (this.course !== 1) this.setHint(this.lastHint, '0'); return; }
    if (!this.open()) {
      this.setHint('HARBOR SAILING SCHOOL — CLOSED (08:00-19:00)', Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0');
      return;
    }
    let nearRack = false;
    for (const r of this.racks) if (this.dist(r.x + 1.1, r.z) < 2.3) { nearRack = true; break; }
    const nearChart = this.dist(this.chartPos.x, this.chartPos.z - 1.2) < 2.5;
    const hintText = nearRack ? (this.boat ? 'Dinghy already out - finish the course' : `E — Rent a dinghy · ${RENT_PRICE} dollars · 3 buoys for ${PAY}`) :
      nearChart ? `Chart — ${this.windText()}` : '';
    this.setHint(hintText, hintText ? '1' : '0');
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && !this.game.dead) {
      if (!this.boat && this.dist(this.slipPos.x, this.slipPos.z) < 5)
        inter.offer({ id: 'sailing-wind-leg', x: this.slipPos.x, y: 1, z: this.slipPos.z, r: 5, priority: 4, label: `Wind Leg - ${PAY_T.petty} dollars entry, 3 clean legs pay ${PAY_T.job} dollars`, act: () => this.startWindLeg() });
      if (nearRack && !this.boat)
        inter.offer({ id: 'sailing-rent', x: this.racks[0].x + 1.1, y: 1, z: this.racks[0].z, r: 4, priority: 3, label: `Rent a dinghy - ${RENT_PRICE} dollars, 3 buoys for ${PAY} dollars`, act: () => this.rent() });
      if (nearChart)
        inter.offer({ id: 'sailing-lesson', x: this.chartPos.x, y: 1, z: this.chartPos.z - 1.2, r: 4, priority: 3, label: 'Lesson - read the wind flag', act: () => { this.game.bus.emit('toast', { big: 'CHART TABLE', small: this.windText() }); this.showPanel('WIND CHECK', this.windText()); } });
    }
    if (!this.game.input.pressed('KeyE')) return;
    if (nearChart) { this.game.bus.emit('toast', { big: 'CHART TABLE', small: this.windText() }); this.showPanel('WIND CHECK', this.windText()); }
    else if (nearRack) this.rent();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.leg === 1) this.endLeg(false); else if (this.boat) this.endCourse(false);
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
    if (this.room) { this.room.tick = undefined; for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } } }
    this.game.gfx.scene.remove(this.rootGroup);
    this.game.gfx.scene.remove(this.extGroup);
    this.extGroup.traverse((o) => { if (o.userData.prop) return; const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.buoyMesh);
    this.buoyMesh.geometry.dispose();
    this.flagMat?.dispose(); this.signMat?.dispose();
    try { this.points.geometry.dispose(); (this.points.material as THREE.Material).dispose(); } catch { /* already gone */ }
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).sailingschool;
  }
}
