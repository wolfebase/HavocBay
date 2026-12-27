/**
 * S2868 - The Tidewater Cigar Loft, rebuilt as a smoky loft front at (313, -559)
 * (the 123,369 pad is already the Recording Studio). Built on the Room / INTERIORS
 * pattern (id 'cigar'), so InteriorLife opens the door and portal-culls the room.
 * One strong shape: a humidor wall front, rolling benches with leaf piles and a
 * ceiling fan with a moving light; one strong light: warm amber pendants. Outside:
 * exactly 6 PropKit props (lamp, sign CIGAR, desk, stall, floodlight, neon SMOKE).
 * DO: a bench for a rolling shift - pick leaf / filler / wrapper, hold to seal,
 * roll 2 cigars in about a minute for 150-300 dollars. The blend desk is a breeze
 * blend: a wind arrow rotates every 8 s and the strength it calls for changes with
 * it - a wrong pick costs one of 3 attempts, not the whole blend. Humidor: a 12
 * dollar cigar restores 15 HP. 10:00-23:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 313, CZ = -559;
const W = 20, D = 12, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x4a3620, CREAM = 0xf0e6cc, PALE = 0x9c8460, LEATHER = 0x6e2f24, BRASS = 0xc9a24a;
const GREEN = 0x4a7a34, GREEN_D = 0x2e5a22, CREAM_W = 0xd8c08a, AMBER = 0xe0a040, RED = 0x9a3030;
const STAGES = ['LEAF', 'FILLER', 'WRAPPER'];
const BLENDS = ['MILD', 'MEDIUM', 'STRONG'];
const SHIFT_TIME = 75, CIGARS = 2, ROLL_HOLD = 1.2, BLEND_HOLD = 1.0;
// wind sector (0 +z, 1 +x, 2 -z, 3 -x) -> the strength the sea breeze calls for
const WIND_BLEND = [0, 1, 2, 1];
const WIND_NAME = ['SOUTH', 'EAST', 'NORTH', 'WEST'];
const WIND_ARROW = ['v', '>', '^', '<'];

interface Person { model: CharacterModel; phase: number; kind: 'roller' | 'lounge' | 'blend' | 'till'; }

export class RoomCigarLoft implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private leavesMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private benchSpots: { x: number; z: number }[] = [];
  private blendPos = { x: CX + 7.6, z: CZ };
  private humidorPos = { x: CX + 5.5, z: CZ - HD + 1.2 };
  private mode: 'none' | 'rolling' | 'blend' = 'none';
  private mLeft = 0;
  private cigar = 0;
  private stage = 0;
  private sel = 0;
  private targets: number[] = [];
  private blendIdx = 0;
  private blendGood = 0;
  private attempts = 3;
  private holdT = 0;
  private lastStick = 0;
  private fan: THREE.Group | null = null;
  private windArrow: THREE.Mesh | null = null;
  private smokeMat: THREE.MeshBasicMaterial | null = null;
  private smokePlanes: THREE.Mesh[] = [];
  private blendRing: InstHandle | null = null;
  private root: THREE.Group | null = null;
  private startX = 0;
  private startZ = 0;
  private rolled = 0;
  private cigarReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).cigar = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,16,8,.92);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a6d2e,#f4d47a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#332810;border:1px solid #c9a24a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      rollers: this.people.filter((p) => p.kind === 'roller').length,
      rolling: this.mode === 'rolling' ? this.cigar : 0,
      mode: this.mode, cigar: this.cigar, stage: this.stage, rolled: this.rolled,
      blend: this.blendIdx, blendGood: this.blendGood, attempts: this.attempts, wind: WIND_NAME[this.windSector()], windTarget: BLENDS[this.windTarget()],
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private nearBench() { return this.benchSpots.find((s) => this.dist(s.x, s.z) < 2.8); }

  private build() {
    const root = new THREE.Group(); root.name = 'cigar-loft-root'; this.game.gfx.scene.add(root);
    const r = new Room('Cigar', this.game.world, root, 0xffd9a0);
    this.roomRef = r.group;
    const k = r.kit;
    for (let i = 0; i < 21; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.48 + i * 0.96), FY, this.Z(-HD + 0.46 + j * 0.92), 0.96, 0.02, 0.92, (i + j) % 2 ? 0x6e5236 : 0x8a6a42, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, PALE); r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.5), FY, this.Z(HD), 8.9, H, 0.15, PALE);
      r.solid(this.X(s * 5.5), FY, this.Z(HD), 4.45, H / 2, 0.08);
    }
    k.box(CX, FY + 2.3, this.Z(HD), 1.6, H - 2.3, 0.15, PALE);
    r.solid(CX, FY + 2.3, this.Z(HD), 0.8, (H - 2.3) / 2, 0.08);
    k.box(this.X(HW), FY + 2.3, this.Z(0), 0.15, H - 2.3, 2.6, PALE);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'cigar-glass');
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xffd9a0, 'cigar-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xefe6d0, true);
    for (const u of [-7, -2, 3, 7.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-5, 0], [0, -3.5], [5, 0.5], [-1, 2]]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, WOOD_D, 3.4);
    for (const bx of [-7.5, -4.5]) for (const bz of [-3.2, 0, 3.2]) {
      const x = this.X(bx), z = this.Z(bz);
      this.benchSpots.push({ x: x + 1.3, z });
      k.box(x, FY, z, 2.4, 0.08, 1.1, WOOD);
      for (const dx of [-1.05, 1.05]) for (const dz of [-0.45, 0.45]) k.box(x + dx, FY, z + dz, 0.09, 0.8, 0.09, WOOD_D);
      k.lump(x - 0.6, FY + 0.08, z - 0.2, 0.16, 0.05, 0.16, GREEN, 0, 0.3);
      k.lump(x + 0.5, FY + 0.08, z + 0.25, 0.14, 0.05, 0.14, GREEN_D, 1.2, 0.3);
      k.box(x + 1.05, FY, z, 0.12, 0.55, 0.12, 0x6b5326);
      // rolling leaf piles on each bench, ready for the next roll
      k.lump(x - 0.45, FY + 0.1, z + 0.35, 0.4, 0.09, 0.3, GREEN, 0.4, 0.4);
      k.lump(x + 0.55, FY + 0.1, z - 0.3, 0.36, 0.09, 0.28, GREEN_D, 1.1, 0.4);
      r.solid(x, FY, z, 1.2, 0.45, 0.55);
      r.look(x + 1.5, FY, z, Math.PI / 2);
    }
    this.buildLeaves(r);
    const hx = this.X(5.5), hz = this.Z(-HD + 0.4);
    k.box(hx, FY, hz, 8, 0.15, 0.9, WOOD_D);
    for (let i = 0; i < 8; i++) {
      k.box(hx - 3.4 + i * 0.97, FY + 0.15, hz, 0.85, 0.9, 0.75, i % 2 ? WOOD : 0x5a452c, 0, 0, 0.5);
      k.box(hx - 3.4 + i * 0.97, FY + 1.05, hz, 0.85, 0.06, 0.75, BRASS);
      k.box(hx - 3.4 + i * 0.97, FY + 0.15, hz + 0.38, 0.5, 0.7, 0.05, BRASS); // brass handle, humidor front
      k.lump(hx - 3.4 + i * 0.97, FY + 0.12, hz + 0.2, 0.3, 0.08, 0.2, GREEN_D, i, 0.5);
    }
    // second humidor shelf above the front, with leaf bundles
    k.box(hx, FY + 1.9, hz, 8, 0.08, 0.8, WOOD_D);
    for (let i = 0; i < 8; i++) k.lump(hx - 3.4 + i * 0.97, FY + 2.05, hz, 0.32, 0.18, 0.24, i % 2 ? GREEN : GREEN_D, i * 0.5, 0.4);
    r.glass(hx, FY + 1.11, hz, 8, 0.5, 0.9);
    r.solid(hx, FY, hz, 4, 0.6, 0.5);
    r.look(hx, FY, hz + 1.3, Math.PI);
    const dx = this.X(7.6), dz = this.Z(0.8);
    k.box(dx, FY, dz, 1.4, 0.08, 2.2, WOOD);
    for (const dz2 of [-0.95, 0.95]) for (const dx2 of [-0.6, 0.6]) k.box(dx + dx2, FY, dz + dz2, 0.09, 0.8, 0.09, WOOD_D);
    for (let i = 0; i < 3; i++) k.boxC(dx + (i - 1) * 0.36, FY + 0.12, dz + 0.3, 0.3, 0.06, 0.5, [CREAM_W, AMBER, RED][i], 0, 0, 0, 0.4);
    k.box(dx - 0.4, FY + 0.08, dz - 0.55, 0.5, 0.22, 0.4, 0xd8d8d0, 0, 0.2);
    r.solid(dx, FY, dz, 0.7, 0.45, 1.1);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-6.2 + i * 1.8), z = this.Z(4.6);
      k.box(x, FY, z, 1.1, 0.42, 0.9, LEATHER);
      k.box(x, FY + 0.42, z - 0.28, 1.1, 0.7, 0.18, LEATHER);
      k.box(x, FY, z + 0.55, 0.9, 0.1, 0.3, WOOD_D);
      k.lump(x + 0.3, FY + 0.42, z + 0.15, 0.1, 0.04, 0.1, AMBER, i, 1.6);
      r.seat(x, FY, z + 1.1, Math.PI);
    }
    const tx = this.X(-9), tz = this.Z(-1.2);
    k.box(tx, FY, tz, 0.7, 0.95, 2.2, WOOD_D);
    k.box(tx + 0.45, FY + 0.95, tz, 1.4, 0.05, 2.3, WOOD);
    k.lump(tx + 0.45, FY + 1.0, tz, 0.22, 0.14, 0.22, BRASS, 0, 0.8);
    r.solid(tx, FY, tz, 0.35, 0.5, 1.1);
    const cxp = this.X(3.2), czp = this.Z(4.6);
    k.box(cxp, FY, czp, 4.4, 0.12, 1.0, WOOD_D);
    k.box(cxp, FY + 0.12, czp, 4.4, 0.4, 1.0, 0x2c2418);
    k.box(cxp, FY + 0.52, czp, 4.4, 0.05, 1.0, WOOD);
    r.glass(cxp, FY + 0.57, czp, 4.4, 0.4, 1.0);
    for (let i = 0; i < 8; i++) k.boxC(cxp - 1.8 + i * 0.52, FY + 0.62, czp, 0.3, 0.08, 0.3, i % 3 ? AMBER : CREAM_W, i * 0.4, 0, 0, 0.5);
    r.solid(cxp, FY, czp, 2.2, 0.55, 0.5);
    r.look(cxp, FY, czp - 1.1, 0);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), 0xc9a24a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-7.5), y: FY, z: this.Z(-3.2), yaw: Math.PI / 2 }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    r.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Cigar')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    this.root = root;
    // Ceiling fan with a warm bulb: one merged mesh, spun in tickRoom (its light pool is static, the blade sweep is the moving light).
    {
      const parts: THREE.BufferGeometry[] = [];
      const hub = new THREE.CylinderGeometry(0.16, 0.16, 0.14, 8).toNonIndexed(); parts.push(hub);
      for (let i = 0; i < 3; i++) {
        const blade = new THREE.BoxGeometry(1.5, 0.035, 0.3).toNonIndexed();
        blade.rotateY((i * Math.PI * 2) / 3); blade.translate(0.85, 0, 0); parts.push(blade);
      }
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (geo) {
        this.fan = new THREE.Group();
        const blades = new THREE.Mesh(geo, mats.std({ color: WOOD_D, roughness: 0.6, metalness: 0.3 }));
        blades.castShadow = false; blades.name = 'cigar-fan';
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), mats.basic({ color: 0xffd98a }));
        bulb.position.y = -0.12;
        this.fan.add(blades, bulb);
        this.fan.position.set(CX, FY + H - 0.5, CZ - 3);
        r.lamp(CX, FY + H - 0.6, CZ - 3, 5.5);
        r.group.add(this.fan);
      }
    }
    // Smoke haze drifting over the lounge (one shared transparent material, 3 soft planes).
    this.smokeMat = mats.uniqueBasic({ color: 0xcfc4b0, transparent: true, opacity: 0.1, depthWrite: false });
    for (let i = 0; i < 3; i++) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.7), this.smokeMat);
      p.position.set(this.X(-6.2 + i * 1.8), FY + 1.25, this.Z(4.6)); p.rotation.y = Math.PI; p.renderOrder = 3; p.name = `cigar-smoke-${i}`;
      this.smokePlanes.push(p); r.group.add(p);
    }
    // Wind arrow above the blend desk: rotates in 8 s sectors (tickRoom / updateBlend).
    {
      const parts: THREE.BufferGeometry[] = [];
      const shaft = new THREE.BoxGeometry(0.12, 0.12, 1.1).toNonIndexed(); parts.push(shaft);
      const head = new THREE.ConeGeometry(0.24, 0.5, 8).toNonIndexed(); head.rotateX(Math.PI / 2); head.translate(0, 0, 0.8); parts.push(head);
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (geo) {
        this.windArrow = new THREE.Mesh(geo, mats.basic({ color: 0x7fd4ff }));
        this.windArrow.position.set(this.blendPos.x, FY + 2.15, this.blendPos.z);
        this.windArrow.visible = false; this.windArrow.name = 'cigar-wind-arrow';
        r.group.add(this.windArrow);
      }
    }
    this.blendRing = inst.add('ring', { x: this.blendPos.x, y: FY + 0.05, z: this.blendPos.z, scale: 1.6, color: 0x7fd4ff, owner: r.group });
    // Smoky loft front on the south pavement: exactly 6 PropKit props.
    props.add(r.ext, 'lamp', { x: CX - 8, z: this.Z(HD + 2), color: AMBER });
    props.add(r.ext, 'floodlight', { x: CX + 8, z: this.Z(HD + 2), color: AMBER });
    props.add(r.ext, 'sign', { x: CX, z: this.Z(HD + 2), text: 'CIGAR', color: AMBER });
    props.add(r.ext, 'neon', { x: CX + 5, y: FY + 3.1, z: this.Z(HD) + 0.25, text: 'SMOKE', color: 0xff9a3d });
    props.add(r.ext, 'stall', { x: CX - 5.5, z: this.Z(HD + 2.6), text: 'LEAF SALE', color: 0x4a7a34 });
    props.add(r.ext, 'desk', { x: CX + 5.5, z: this.Z(HD + 2.6), text: 'BLEND' });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, 0x6b5326); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, 0x6b5326); }
    roomShell(r, ex, 0x8a4a34, true, 2);
    ex.flush(r.ext, 'cigar-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#1c1206'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb040'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('TIDEWATER CIGAR LOFT', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(HD) + 0.12); sign.name = 'cigar-sign'; r.ext.add(sign);
  }

  private buildLeaves(r: Room) {
    this.leavesMat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.05, emissive: 0x3a5a20, emissiveIntensity: 0.12 });
    const geo = new THREE.BoxGeometry(0.34, 0.03, 0.14);
    const inst = new THREE.InstancedMesh(geo, this.leavesMat, 36);
    const dummy = new THREE.Object3D(); const col = new THREE.Color(); let i = 0;
    for (const b of this.benchSpots) for (let j = 0; j < 6; j++) {
      dummy.position.set(b.x - 1.3 - 0.9 + (j % 3) * 0.55, FY + 0.1, b.z - 0.35 + Math.floor(j / 3) * 0.7);
      dummy.rotation.set(0, (j * 0.7) % Math.PI, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(j % 2 ? GREEN : GREEN_D)); i++;
    }
    inst.name = 'cigar-leaves'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.roomGroup().add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }
  private roomGroup(): THREE.Group { return this.roomRef; }
  private roomRef!: THREE.Group;

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-6.2), this.Z(-3.2), Math.PI / 2, 'roller');
    this.person(MODELS.man, false, this.X(-3.2), this.Z(3.2), Math.PI / 2, 'roller');
    this.person(MODELS.woman, true, this.X(-6.2), this.Z(3.4), Math.PI, 'lounge');
    this.person(MODELS.man, false, this.X(-4.4), this.Z(3.4), Math.PI, 'lounge');
    this.person(MODELS.woman, true, this.X(-2.6), this.Z(3.4), Math.PI, 'lounge');
    this.person(MODELS.man, false, this.X(-0.8), this.Z(3.4), Math.PI, 'lounge');
    this.person(MODELS.woman, true, this.X(6.9), this.Z(0.8), -Math.PI / 2, 'blend');
    this.person(MODELS.man, false, this.X(-8.2), this.Z(-1.2), Math.PI / 2, 'till');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'roller') o.rotation.y = Math.PI / 2 + Math.sin(t * 2.2 + p.phase) * 0.16;
      else if (p.kind === 'lounge') o.rotation.y = Math.PI + Math.sin(t * 0.5 + p.phase) * 0.1;
      else if (p.kind === 'blend') o.rotation.y = -Math.PI / 2 + Math.sin(t * 0.8 + p.phase) * 0.2;
      else o.rotation.y = Math.PI / 2 + Math.sin(t * 0.4 + p.phase) * 0.3;
    }
    if (this.leavesMat) this.leavesMat.emissiveIntensity = 0.1 + Math.sin(t * 1.4) * 0.04 + this.game.gfx.night * 0.12;
    if (this.fan) this.fan.rotation.y += dt * 6;
    if (this.smokeMat) this.smokeMat.opacity = 0.09 + Math.sin(t * 0.7) * 0.03 + this.game.gfx.night * 0.03;
    for (let i = 0; i < this.smokePlanes.length; i++) this.smokePlanes[i].position.x = this.X(-6.2 + i * 1.8) + Math.sin(t * 0.4 + i * 1.7) * 0.35;
    if (this.windArrow?.visible) this.windArrow.rotation.y = this.windSector() * Math.PI / 2;
  }

  /** Wind sector: biased by game.weather.wind, but advances one sector every 8 s regardless, so the blend never settles. */
  private windSector() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    let base = 0;
    if (w) { let a = (Math.atan2(w.x, w.z) + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; base = Math.floor(a / (Math.PI / 2)) % 4; }
    return ((base % 4) + Math.floor(this.game.time / 8)) % 4;
  }
  private windTarget() { return WIND_BLEND[this.windSector()]; }

  private show(title: string) { this.pTitle.textContent = title; this.panel.style.display = 'block'; this.hint.style.opacity = '0'; }
  private endMode(pay: boolean) {
    if (this.mode === 'rolling' && pay) {
      const gain = 150 + Math.round(150 * (this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'cigar rolling shift' });
      this.game.bus.emit('toast', { big: `${CIGARS} CIGARS ROLLED`, small: `Shift done in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
    } else if (this.mode === 'blend' && pay) {
      const gain = 100 + this.blendGood * 50;
      this.game.bus.emit('cash', { amount: gain, reason: 'cigar blend quiz' });
      this.game.bus.emit('toast', { big: 'BLEND APPROVED', small: `${this.blendGood}/3 correct - +${gain} dollars` });
    } else if (this.mode !== 'none') {
      this.game.bus.emit('toast', { big: this.mode === 'rolling' ? 'SHIFT ENDED' : 'BLEND REJECTED', small: 'No pay - the leaves stay loose' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
    if (this.windArrow) this.windArrow.visible = false;
  }
  private startRolling(nb: { x: number; z: number }) {
    this.mode = 'rolling'; this.mLeft = SHIFT_TIME; this.cigar = 0; this.stage = 0; this.sel = 0; this.holdT = 0; this.rolled = 0;
    this.startX = nb.x; this.startZ = nb.z;
    this.targets = []; for (let i = 0; i < CIGARS * 3; i++) this.targets.push(Math.floor(Math.random() * 3));
    this.show('ROLLING SHIFT'); this.pBody.textContent = `Roll ${CIGARS} cigars - pick with A/D, hold to seal`;
  }
  private startBlend() {
    this.mode = 'blend'; this.mLeft = 120; this.blendIdx = 0; this.blendGood = 0; this.attempts = 3; this.sel = 0; this.holdT = 0;
    this.startX = this.blendPos.x; this.startZ = this.blendPos.z;
    this.show('BREEZE BLEND'); this.pBody.textContent = 'Match the wind arrow - it turns every 8 s';
  }

  private cyclePick(dir: number) { this.sel = (this.sel + dir + 3) % 3; }
  private pollPick() {
    if (this.game.input.pressed('KeyA')) this.cyclePick(-1);
    if (this.game.input.pressed('KeyD')) this.cyclePick(1);
    const sx = this.game.input.stickX;
    if (sx > 0.6 && this.lastStick <= 0.6) this.cyclePick(1);
    if (sx < -0.6 && this.lastStick >= -0.6) this.cyclePick(-1);
    this.lastStick = sx;
  }
  private confirmRoll() {
    this.holdT = 0;
    if (this.sel === this.targets[this.cigar * 3 + this.stage]) {
      this.stage++;
      if (this.stage >= 3) { this.stage = 0; this.cigar++; this.rolled++; }
      if (this.cigar >= CIGARS) this.endMode(true);
    } else {
      this.game.shake += 0.01; this.stage = 0;
      this.game.bus.emit('toast', { big: 'WRONG PICK', small: `Cigar ${this.cigar + 1} resets - needs ${STAGES[this.targets[this.cigar * 3]]} first` });
    }
  }
  private confirmBlend() {
    this.holdT = 0;
    const want = this.windTarget();
    if (this.sel === want) {
      this.blendGood++; this.blendIdx++;
      if (this.blendIdx >= 3) this.endMode(this.blendGood >= 2);
    } else {
      // Wrong pick costs one attempt only: the step stays, the wind keeps moving.
      this.attempts--;
      this.game.shake += 0.01;
      this.game.bus.emit('toast', { big: 'WIND SHIFTED', small: `Breeze wants ${BLENDS[want]} now - ${this.attempts} attempt${this.attempts === 1 ? '' : 's'} left` });
      if (this.attempts <= 0) this.endMode(false);
    }
  }
  private updateRolling(dt: number) {
    this.mLeft -= dt; this.pollPick();
    if (this.nearBench() && this.game.input.down('KeyE') && !(this.game as any).interact) {
      this.holdT += dt; if (this.holdT >= ROLL_HOLD) { this.confirmRoll(); if (this.mode === 'none') return; }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    if (this.mode !== 'rolling') return;
    (this.game as any).interact?.offer({ id: 'cigar-confirm', x: this.startX, y: FY, z: this.startZ, r: 3, priority: 6, hold: ROLL_HOLD,
      label: `Hold: ${STAGES[this.stage]} = ${STAGES[this.sel]}`, act: () => this.confirmRoll() });
    const body = `CIGAR ${this.cigar + 1}/${CIGARS} - ${STAGES[this.stage]} needs ${STAGES[this.targets[this.cigar * 3 + this.stage]]} - pick ${STAGES[this.sel]} - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.rolled / CIGARS * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }
  private updateBlend(dt: number) {
    this.mLeft -= dt; this.pollPick();
    const sec = this.windSector();
    if (this.windArrow) { this.windArrow.visible = true; this.windArrow.rotation.y = sec * Math.PI / 2; }
    if (this.dist(this.blendPos.x, this.blendPos.z) < 2.8 && this.game.input.down('KeyE') && !(this.game as any).interact) {
      this.holdT += dt; if (this.holdT >= BLEND_HOLD) { this.confirmBlend(); if (this.mode === 'none') return; }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    if (this.mode !== 'blend') return;
    const want = this.windTarget();
    (this.game as any).interact?.offer({ id: 'cigar-blend', x: this.blendPos.x, y: FY, z: this.blendPos.z, r: 3, priority: 6, hold: BLEND_HOLD,
      label: `Hold: blend ${BLENDS[this.sel]} (wind ${WIND_NAME[sec]} ${WIND_ARROW[sec]})`, act: () => this.confirmBlend() });
    const body = `BLEND ${this.blendIdx + 1}/3 - wind ${WIND_NAME[sec]} ${WIND_ARROW[sec]} wants ${BLENDS[want]} - pick ${BLENDS[this.sel]} - ${this.attempts} attempts - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.blendIdx / 3 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }

  private buyCigar() {
    if (this.game.time < this.cigarReady) { this.game.bus.emit('toast', { big: 'STILL SMOKING', small: 'The last cigar is not finished' }); return; }
    if (this.game.player.cash < 12) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A cigar costs 12 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -12, reason: 'cigar loft cigar' });
    this.game.player.health = Math.min(100, this.game.player.health + 15);
    this.cigarReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'CIGAR LIT', small: '+15 HP - smoke it slow' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (!this.roomRef) return;
    this.visible = this.roomRef.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb040' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 8) { this.endMode(false); return; }
      if (this.mode === 'rolling') this.updateRolling(dt); else this.updateBlend(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER CIGAR LOFT - CLOSED (10:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nb = this.nearBench();
    const nearBlend = this.dist(this.blendPos.x, this.blendPos.z) < 2.8;
    const nearHumidor = this.dist(this.humidorPos.x, this.humidorPos.z) < 3;
    this.hint.textContent = nb ? `Rolling shift: ${CIGARS} cigars, 150-300 dollars`
      : nearBlend ? 'Breeze blend: match the wind arrow, 3 attempts'
      : nearHumidor ? (this.game.time < this.cigarReady ? 'Humidor - cigar rest...' : 'Humidor cigar: 12 dollars, +15 HP') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    const inter = (this.game as any).interact;
    if (inter && nb) inter.offer({ id: 'cigar-roll', x: nb.x, y: FY, z: nb.z, r: 3, priority: 4, label: `Rolling shift - ${CIGARS} cigars`, act: () => this.startRolling(nb) });
    else if (!inter && nb && this.game.input.pressed('KeyE')) this.startRolling(nb);
    if (inter && nearBlend) inter.offer({ id: 'cigar-blend-start', x: this.blendPos.x, y: FY, z: this.blendPos.z, r: 3, priority: 4, label: 'Breeze blend - wind arrow quiz', act: () => this.startBlend() });
    else if (!inter && nearBlend && this.game.input.pressed('KeyE')) this.startBlend();
    if (inter && nearHumidor && this.game.time >= this.cigarReady) inter.offer({ id: 'cigar-humidor', x: this.humidorPos.x, y: FY, z: this.humidorPos.z, r: 3, priority: 4, label: 'Humidor cigar - 12 dollars, +15 HP', act: () => this.buyCigar() });
    else if (!inter && nearHumidor && this.game.input.pressed('KeyE')) this.buyCigar();
  }
  busy() { return this.mode !== 'none'; }
  dispose() {
    this.panel?.remove(); this.hint?.remove();
    this.blendRing?.remove(); this.blendRing = null;
    if (this.root) { this.game.gfx.scene.remove(this.root); this.root = null; } // geometries include PropKit caches: do not dispose shared ones
    this.signMat?.dispose(); this.leavesMat?.dispose(); this.smokeMat?.dispose();
    delete (this.game as any).cigar;
  }
}
