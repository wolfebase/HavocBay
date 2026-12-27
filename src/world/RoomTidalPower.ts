/**
 * S320 - The Tidal Power Station: a 24 x 14 m walk-in tidal power station at
 * block centre (-220, -104) in Rust Docks, north door at (-220, -112) facing
 * -z. Room / INTERIORS pattern (id 'tidalpower'), so InteriorLife opens the
 * door and portal-culls it. Inside: 3 turbine halls with spinning rotors
 * (one InstancedMesh), 4 control consoles, a cable rack, a flood channel
 * and a brass gauge wall; 2 engineers, 2 technicians and 4 visitors.
 * DO: E at a console for a 5-minute load shift, E at a turbine for a
 * 90 s timing-bar run, E at the kiosk for a 5 dollar tea. Open 07:00-19:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { takeUpTo } from '../core/Wallet';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -220, CZ = -104;
const W = 24, D = 14, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const STEEL = 0x8a98a4, STEEL_D = 0x55616c, PANEL = 0x33424a, PANEL2 = 0x43555e;
const CYAN = 0x27d8e8, AMBER = 0xffb03a, RED = 0xe83a3a, GREEN = 0x3ae07a, BRASS = 0xc9a24a, WOOD = 0x6a5236;
const TURB = [-8, 0, 8];          // turbine x offsets
const CONSOLES = [-9, -3, 3, 9];  // console x offsets, south wall
const KIOSK_X = CX + 10.6, KIOSK_Z = CZ + 5.2;

interface Person { model: CharacterModel; phase: number; }
interface Shift { idx: number; left: number; hold: number; target: number[]; sel: number; }
interface Run { elapsed: number; hits: number; misses: number; zoneLo: number; zoneHi: number; turbine: number; }

export class RoomTidalPower implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pZone: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private warnMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private rotors!: THREE.InstancedMesh;
  private flood!: THREE.Mesh;
  private people: Person[] = [];
  private gauges: { tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D; phase: number }[] = [];
  private shift: Shift | null = null;
  private run: Run | null = null;
  private teaCd = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private gaugeTimer = 0;
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).tidalpower = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8f0ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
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
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, turbines: 3, balancing: !!this.shift, shift: this.shift ? this.shift.idx : -1, run: !!this.run, people: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'tidalpower-root'; this.game.gfx.scene.add(root);
    const r = new Room('TidalPower', this.game.world, root, 0xbfeef2);
    this.room = r;
    const k = r.kit;
    // floor: steel plates with cyan channel stripes along the south edge
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++) {
      const stripe = j === 0 || j === 13;
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, stripe ? ((i % 2) ? CYAN : 0x1c2a30) : ((i + j) % 2 ? PANEL2 : PANEL), 0, stripe ? 0.25 : 0, 4);
    }
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PANEL);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PANEL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap + gauge-wall windows either side
    k.box(this.X(-8.6), FY, this.Z(-HD), 6.8, H, 0.15, PANEL);
    k.box(this.X(8.6), FY, this.Z(-HD), 6.8, H, 0.15, PANEL);
    k.box(CX, FY + 2.7, this.Z(-HD), 3.2, H - 2.7, 0.15, PANEL);
    r.solid(this.X(-8.6), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(this.X(8.6), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.6, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.4), FY, this.Z(-HD), 2.6, 1.1, 0.15, PANEL);
      k.box(this.X(s * 5.4), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, PANEL);
      pane(r.ext, this.X(s * 5.4), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'tidal-glass');
      r.window(this.X(s * 5.4), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 5.4), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0x9fe8f0, 'tidal-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8dee2, true);
    for (const u of [-8, 0, 8]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // red warning lamps (night)
    this.warnMat = mats.unique({ color: 0x550000, emissive: RED, emissiveIntensity: 0.2, roughness: 0.4 });
    for (const [u, v] of [[-10.5, -6], [10.5, -6], [-10.5, 6], [10.5, 6]] as [number, number][]) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.warnMat);
      m.position.set(this.X(u), FY + H - 0.35, this.Z(v)); m.name = 'tidal-warning'; r.group.add(m);
      k.box(this.X(u), FY + H - 0.22, this.Z(v), 0.3, 0.06, 0.3, STEEL_D);
    }
    this.buildTurbines(k, r);
    this.buildConsoles(k, r);
    this.buildExtras(k, r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), CYAN);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-9.5), y: FY, z: this.Z(-5), yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-TidalPower@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a5560);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, CYAN); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, CYAN); }
    roomShell(r, ex, 0x6f8a8c, false, 1);
    ex.flush(r.ext, 'tidal-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#06181c'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#27d8e8'; g.shadowBlur = 16; g.fillStyle = '#c8f4ff'; g.fillText('TIDAL POWER', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'tidal-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildTurbines(k: DressKit, r: Room) {
    // 3 halls: pit, housing, nose cone; rotors live in one InstancedMesh
    for (const u of TURB) {
      const x = this.X(u), z = this.Z(-4.6);
      k.prism(x, FY, z, 1.6, 1.2, STEEL_D, 12);                    // turbine pit
      k.box(x, FY + 0.6, z + 1.9, 3.4, 2.2, 1.0, PANEL2);          // housing
      k.box(x, FY + 2.2, z + 1.9, 3.6, 0.12, 1.2, STEEL);           // housing cap
      k.box(x - 1.3, FY + 0.4, z + 1.9, 0.3, 0.8, 0.3, AMBER, 0, 0.6);
      k.box(x + 1.3, FY + 0.4, z + 1.9, 0.3, 0.8, 0.3, CYAN, 0, 0.6);
      k.prism(x, FY + 1.1, z + 1.45, 0.34, 0.5, STEEL, 10);         // nose cone
      r.solid(x, FY, z + 1.9, 1.7, 1.1, 0.5);
      r.lamp(x, FY + 2.4, z, 4.2);
      r.look(x, FY, z + 3.4, 0);
    }
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const blade = new THREE.BoxGeometry(0.5, 1.55, 0.08).translate(0, 0.95, 0);
      blade.rotateZ((i * Math.PI * 2) / 3);
      parts.push(blade);
    }
    const hub = new THREE.CylinderGeometry(0.3, 0.3, 0.3, 10).rotateX(Math.PI / 2);
    parts.push(hub);
    const geo = mergeGeometries(parts)!;
    this.rotors = new THREE.InstancedMesh(geo, mats.std({ color: 0xd8e8ee, roughness: 0.35, metalness: 0.6, emissive: CYAN, emissiveIntensity: 0.15 }), 3);
    this.rotors.name = 'tidal-rotors';
    for (let i = 0; i < 3; i++) {
      this.dummy.position.set(this.X(TURB[i]), FY + 1.15, this.Z(-4.6) + 1.25);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.rotors.setMatrixAt(i, this.dummy.matrix);
      this.rotors.setColorAt(i, this.tmpColor.setHex(i === 1 ? AMBER : CYAN));
    }
    this.rotors.instanceMatrix.needsUpdate = true;
    r.group.add(this.rotors);
  }

  private buildConsoles(k: DressKit, r: Room) {
    for (const u of CONSOLES) {
      const x = this.X(u), z = this.Z(5.2);
      k.box(x, FY, z, 3.0, 1.05, 0.9, STEEL_D);
      k.box(x, FY + 1.05, z, 3.2, 0.06, 1.1, STEEL);
      k.box(x - 1.1, FY + 1.1, z, 0.7, 0.25, 0.4, 0x1a2228);
      k.box(x + 1.2, FY + 1.1, z - 0.1, 0.16, 0.16, 0.16, GREEN, 0, 1.2);
      const tex = canvasTex(256, 72, () => {});
      const sm = new THREE.MeshStandardMaterial({ color: 0x0a1418, emissiveMap: tex, map: tex, emissive: 0xffffff, emissiveIntensity: 1.0, roughness: 0.3 });
      const scr = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.8, 0.08), sm);
      scr.position.set(x + 0.2, FY + 1.85, z - 0.35); scr.rotation.y = Math.PI; scr.name = `tidal-screen-${u}`; r.group.add(scr);
      this.gauges.push({ tex, ctx: tex.image.getContext('2d') as CanvasRenderingContext2D, phase: u * 0.7 });
      r.solid(x, FY, z, 1.5, 0.52, 0.45);
      r.lamp(x, FY + 2.4, z, 3.6);
      r.look(x, FY, z - 1.6, 0);
    }
    // brass gauge wall on the east wall
    for (let i = 0; i < 5; i++) {
      const z = this.Z(-4.5 + i * 2.3);
      k.prism(this.X(HW - 0.25), FY + 1.9, z, 0.42, 0.18, BRASS, 12, 0.5);
      k.box(this.X(HW - 0.25), FY + 2.1, z, 0.9, 0.08, 0.9, BRASS, 0, 0.4);
    }
    k.box(this.X(HW - 0.25), FY, CZ, 0.15, 2.8, 11.5, WOOD);
  }

  private buildExtras(k: DressKit, r: Room) {
    // cable rack: rails + coiled cables along the west wall
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 2.4);
      k.box(this.X(-HW + 0.35), FY + 0.9, z, 0.5, 0.1, 1.6, STEEL);
      k.prism(this.X(-HW + 0.35), FY + 0.9, z - 0.7, 0.12, 0.9, STEEL_D, 6);
      k.prism(this.X(-HW + 0.35), FY + 0.9, z + 0.7, 0.12, 0.9, STEEL_D, 6);
      for (let c = 0; c < 3; c++) k.prism(this.X(-HW + 0.35), FY + 0.55, z, 0.24 + c * 0.02, 0.14, [RED, CYAN, AMBER][c], 8);
    }
    // flood channel: sloped tray + animated water along the east side
    k.box(this.X(HW - 1.3), FY, CZ, 1.8, 0.35, 11.5, STEEL_D);
    this.flood = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.16, 11.2), mats.std({ color: 0x2a9ab8, transparent: true, opacity: 0.75, roughness: 0.12, metalness: 0.3, emissive: CYAN, emissiveIntensity: 0.25 }));
    this.flood.position.set(this.X(HW - 1.3), FY + 0.4, CZ); this.flood.name = 'tidal-flood'; r.group.add(this.flood);
    r.solid(this.X(HW - 1.3), FY, CZ, 0.9, 0.18, 5.7);
    // kiosk: tea counter in the SE corner
    k.box(KIOSK_X, FY, KIOSK_Z, 2.4, 1.05, 1.0, WOOD);
    k.box(KIOSK_X, FY + 1.05, KIOSK_Z, 2.6, 0.06, 1.2, CYAN, 0, 0.35);
    for (let i = 0; i < 4; i++) k.lump(KIOSK_X - 0.8 + i * 0.5, FY + 1.15, KIOSK_Z, 0.16, 0.14, 0.16, [RED, GREEN, AMBER, 0xffffff][i]);
    k.box(KIOSK_X, FY + 1.1, KIOSK_Z - 0.9, 1.6, 1.2, 0.3, PANEL2);
    r.solid(KIOSK_X, FY, KIOSK_Z, 1.2, 0.52, 0.5);
    r.lamp(KIOSK_X, FY + 2.4, KIOSK_Z, 3.4);
    r.look(KIOSK_X, FY, KIOSK_Z - 1.6, 0);
    // spare turbine parts crate + tool bench in the centre bay
    k.box(CX, FY, this.Z(1.2), 2.2, 0.9, 1.2, WOOD);
    k.prism(CX - 0.5, FY + 0.9, this.Z(1.2), 0.3, 0.5, STEEL, 8);
    k.prism(CX + 0.5, FY + 0.9, this.Z(1.2), 0.3, 0.5, STEEL_D, 8);
    r.solid(CX, FY, this.Z(1.2), 1.1, 0.45, 0.6);
    r.lamp(CX, FY + 2.4, this.Z(1.2), 3.6);
  }

  private person(female: boolean, x: number, z: number, yaw: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('worker', female, () => 0.15 + this.people.length * 0.19));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37 });
    return m;
  }

  private buildPeople() {
    const spots: [boolean, number, number, number][] = [
      [false, this.X(-9.5), this.Z(-2.4), 0], [false, this.X(-1), this.Z(-2.6), 0],
      [true, this.X(5), this.Z(-2.6), 0], [false, this.X(10.5), this.Z(-2.4), -Math.PI / 2],
      [true, this.X(-6), this.Z(3.6), Math.PI], [false, this.X(0), this.Z(3.6), Math.PI],
      [true, this.X(6), this.Z(3.6), Math.PI], [false, this.X(9.2), this.Z(1.2), 0],
    ];
    for (const [f, x, z, y] of spots) this.person(f, x, z, y);
  }

  private drawGauges(t: number) {
    for (const g of this.gauges) {
      const c = g.ctx; if (!c) continue;
      c.fillStyle = '#07120a'; c.fillRect(0, 0, 256, 72);
      c.strokeStyle = 'rgba(39,216,232,.25)'; c.lineWidth = 1;
      for (let x = 0; x <= 256; x += 32) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, 72); c.stroke(); }
      c.beginPath();
      for (let x = 0; x < 256; x++) {
        const y = 38 + Math.sin(x * 0.15 + t * 2.2 + g.phase) * (this.shift ? 22 : 7) + Math.sin(x * 0.04 + t * 5 + g.phase) * 3;
        if (x === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.strokeStyle = this.shift ? '#ffb03a' : '#27d8e8'; c.lineWidth = 2; c.stroke();
      c.fillStyle = '#7fe8f0'; c.font = 'bold 11px monospace';
      c.fillText(this.shift ? `LOAD ${this.shift.idx + 1}/6` : 'TURBINE OK', 6, 12);
      g.tex.needsUpdate = true;
    }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.0015;
    }
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) >= 600) return;
    // rotors spin; a balancing shift spins the selected turbine faster
    for (let i = 0; i < 3; i++) {
      const speed = this.shift && this.shift.sel === i ? 3.2 : 1.1 + i * 0.15;
      this.dummy.position.set(this.X(TURB[i]), FY + 1.15, this.Z(-4.6) + 1.25);
      this.dummy.rotation.set(0, 0, (t * speed + i * 1.1) % (Math.PI * 2)); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.rotors.setMatrixAt(i, this.dummy.matrix);
    }
    this.rotors.instanceMatrix.needsUpdate = true;
    this.flood.position.y = FY + 0.4 + Math.sin(t * 1.4) * 0.015;
    this.flood.scale.x = 1 + Math.sin(t * 1.4) * 0.02;
    this.gaugeTimer -= dt;
    if (this.gaugeTimer <= 0) { this.gaugeTimer = 0.25; this.drawGauges(t); }
  }

  private startShift() {
    const target: number[] = [];
    for (let i = 0; i < 6; i++) target.push(Math.floor(Math.random() * 3));
    this.shift = { idx: 0, left: 300, hold: 0, target, sel: 0 };
    this.pTitle.textContent = 'TIDAL LOAD SHIFT';
    this.pZone.style.display = 'none';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'LOAD SHIFT', small: 'A/D to pick the turbine, hold E for 2 s at the console' });
  }

  private endShift(success: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (success) {
      const pay = 200 + Math.floor(Math.random() * 251);
      this.game.bus.emit('cash', { amount: pay, reason: 'tidal load shift' });
      this.game.bus.emit('toast', { big: 'GRID BALANCED', small: `All 6 load steps done - paid ${pay} dollars` });
    } else if (this.shift) {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The grid overloaded - no payout' });
    }
    this.shift = null;
  }

  private startRun(turbine: number) {
    this.run = { elapsed: 0, hits: 0, misses: 0, zoneLo: 0.4, zoneHi: 0.56, turbine };
    this.pTitle.textContent = `TURBINE ${turbine + 1} TIMING RUN`;
    this.pZone.style.display = 'block';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'TURBINE TIMING RUN', small: 'Press E in the green zone - 5 hits in 90 s' });
  }

  private endRun(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok) {
      const pay = 100 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: pay, reason: 'tidal turbine timing run' });
      this.game.bus.emit('toast', { big: 'TURBINE TUNED', small: `5 clean hits - paid ${pay} dollars` });
    } else if (this.run) {
      this.game.bus.emit('toast', { big: 'RUN FAILED', small: `Only ${this.run.hits}/5 hits - no payout` });
    }
    this.run = null;
  }

  private newZone() {
    if (!this.run) return;
    const w = 0.12 + Math.random() * 0.06;
    const lo = 0.15 + Math.random() * (0.7 - w);
    this.run.zoneLo = lo; this.run.zoneHi = lo + w;
  }

  private sweepPos(): number {
    if (!this.run) return 0;
    const ph = (this.run.elapsed * 0.65) % 2;
    return ph < 1 ? ph : 2 - ph;
  }

  private setPanel(body: string, fill: number, zoneLo?: number, zoneHi?: number) {
    this.pFill.style.width = `${(Math.min(1, Math.max(0, fill)) * 100).toFixed(1)}%`;
    if (zoneLo !== undefined && zoneHi !== undefined) {
      this.pZone.style.left = `${(zoneLo * 100).toFixed(1)}%`;
      this.pZone.style.width = `${((zoneHi - zoneLo) * 100).toFixed(1)}%`;
    }
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  private consoleNear(): boolean {
    for (const u of CONSOLES) if (this.dist(this.X(u), this.Z(3.6)) < 2.8) return true;
    return false;
  }
  private turbineNear(): number {
    for (let i = 0; i < 3; i++) if (this.dist(this.X(TURB[i]), this.Z(-2.6)) < 2.8) return i;
    return -1;
  }

  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    this.teaCd = Math.max(0, this.teaCd - dt);
    if (pd < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#27d8e8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    this.warnMat.emissiveIntensity = this.game.gfx.night > 0.5 ? 1.2 + Math.sin(this.game.time * 4) * 0.9 : 0.2;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }

    if (this.shift) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || !this.consoleNear()) { this.endShift(false); return; }
      const s = this.shift;
      s.left -= dt;
      if (this.game.input.down('KeyA')) s.sel = Math.max(0, s.sel - 1);
      if (this.game.input.down('KeyD')) s.sel = Math.min(2, s.sel + 1);
      if (this.game.input.down('KeyE')) {
        if (s.sel === s.target[s.idx]) {
          s.hold += dt;
          if (s.hold >= 2) {
            s.idx++; s.hold = 0;
            if (s.idx >= 6) { this.endShift(true); return; }
            this.game.bus.emit('toast', { big: 'STEP BALANCED', small: `${s.idx}/6 done` });
          }
        } else { s.hold = Math.max(0, s.hold - dt * 2); }
      } else s.hold = Math.max(0, s.hold - dt * 2);
      this.setPanel(`STEP ${Math.min(6, s.idx + 1)}/6 - need turbine ${s.target[s.idx] + 1}, selected ${s.sel + 1} - hold E (${s.hold.toFixed(1)} s) - ${Math.ceil(s.left)} s left`, s.idx / 6);
      if (s.left <= 0) this.endShift(false);
      return;
    }
    if (this.run) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.turbineNear() !== this.run.turbine) { this.endRun(false); return; }
      this.run.elapsed += dt;
      const pos = this.sweepPos();
      this.setPanel(`HITS ${this.run.hits}/5 - MISSES ${this.run.misses}/3 - E in the green - ${Math.ceil(90 - this.run.elapsed)} s left`, pos, this.run.zoneLo, this.run.zoneHi);
      if (this.game.input.pressed('KeyE')) {
        if (pos >= this.run.zoneLo && pos <= this.run.zoneHi) {
          this.run.hits++; this.newZone();
          if (this.run.hits >= 5) { this.endRun(true); return; }
        } else {
          this.run.misses++;
          if (this.run.misses >= 3) { this.endRun(false); return; }
        }
      }
      if (this.run.elapsed >= 90) this.endRun(false);
      return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDAL POWER - CLOSED (07:00-19:00)';
      this.hint.style.opacity = pd < 60 ? '1' : '0';
      return;
    }
    if (this.consoleNear()) {
      this.hint.textContent = 'E - Tidal load shift (5 min, 6 steps)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startShift();
    } else if (this.turbineNear() >= 0) {
      this.hint.textContent = 'E - Turbine timing run (90 s, 5 hits)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startRun(this.turbineNear());
    } else if (this.dist(KIOSK_X, KIOSK_Z - 1.6) < 2.6) {
      this.hint.textContent = this.teaCd > 0 ? `KIOSK - tea ready in ${Math.ceil(this.teaCd)} s` : 'E - Tea (5 dollars, +10 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.teaCd <= 0) {
        this.teaCd = 30;
        takeUpTo(this.game, 5, 'kiosk tea');
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'TEA', small: '5 dollars - +10 HP' });
      }
    } else {
      this.hint.style.opacity = '0';
    }
  }
}
