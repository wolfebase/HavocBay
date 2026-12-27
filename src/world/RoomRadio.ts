/**
 * S107 — Bayline FM: a 20 x 12 m walk-in radio studio at (-41, -105)
 * in Crown Heights, north door at (-41, -111) facing -z. Room / INTERIORS pattern
 * (id 'radio'), so InteriorLife opens the door and portal-culls it. Inside: a live
 * studio with a mixing desk and 2 turntables, a talk mic on a boom arm, a glassed
 * presenter booth, a transmitter room with antenna gauges, a news desk and a
 * green-room sofa; 1 presenter, 2 engineers and 4 listeners.
 * DO: E at the mixing desk runs a 5-minute on-air shift — a timing bar sweeps, hit
 * E in the green zone 8 times to keep the show live, 3 misses end it with no pay,
 * completing it pays 150-300 dollars. E at the transmitter runs the 3-step request
 * line (A/D to pick a track, hold E 1 s to play it, a wrong track resets that
 * request), 50 dollars per completed request. E at the green-room fridge is a
 * 5-dollar snack (+10 HP). Open 06:00-24:00, red ON AIR lamp and desk glow at night.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = -105; // the gallery (ArtHeist.ts) stands in the middle of the block
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const DARK = 0x232830, PANEL = 0x2e3942, STEEL = 0x8a98a4, STEEL_D = 0x55616c;
const CYAN = 0x27d8e8, RED = 0xe83a3a, GREEN = 0x3ae07a, AMBER = 0xffb03a, WOOD = 0x6a5236;
const TRACKS = ['TIDEWATER SHUFFLE', 'KELP AND NEON', 'HARBOUR LIGHTS', 'SALT AIR WALTZ', 'PIER NINE BOOGIE', 'MIDLINE BLUES'];
const COLS = [0x27d8e8, 0xe83a3a, 0xffb03a, 0x3ae07a, 0xb45ae0, 0x3a9ac8];

interface Person { model: CharacterModel; phase: number; kind: 'presenter' | 'engineer' | 'listener'; }
interface Shift { left: number; hits: number; misses: number; elapsed: number; zoneLo: number; zoneHi: number; }
interface RequestLine { step: number; target: number; sel: number; hold: number; }

export class RoomRadio implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pZone: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private onAirMat!: THREE.MeshStandardMaterial;
  private deskGlowMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private needles: THREE.Mesh[] = [];
  private screenTex!: THREE.CanvasTexture;
  private screenCtx!: CanvasRenderingContext2D;
  private screenTimer = 0;
  private shift: Shift | null = null;
  private request: RequestLine | null = null;
  private snackCdUntil = 0;
  private lastBody = '';
  private visible = false;
  private dimmed = false;
  private deskPos = { x: CX - 3, z: CZ + 1 };
  private txPos = { x: CX + 6.5, z: CZ + 4.6 };
  private fridgePos = { x: CX - 8.2, z: CZ + 4.6 };

  constructor(private game: Game) {
    (game as any).radio = this;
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
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      staff: this.people.length, onair: !!this.shift,
      hits: this.shift?.hits ?? 0, misses: this.shift?.misses ?? 0,
      requests: this.request ? this.request.step : 0, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { return this.game.gfx.timeOfDay >= 6; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'radio-root'; this.game.gfx.scene.add(root);
    const r = new Room('Radio', this.game.world, root, 0xb8ecff);
    this.room = r;
    const k = r.kit;
    // studio floor: dark carpet tiles with a cyan centre strip
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, j === 5 || j === 6 ? 0x2a3a42 : ((i + j) % 2 ? 0x323a42 : 0x2b333c), 0, 0, 4);
    // walls: south + sides solid; north with door gap and two windows
    k.box(CX, FY, this.Z(HD), W, H, 0.15, DARK);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, DARK); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.2), FY, this.Z(-HD), 8.3, H, 0.15, DARK);
    k.box(this.X(6.2), FY, this.Z(-HD), 8.3, H, 0.15, DARK);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, DARK);
    r.solid(this.X(-6.2), FY, this.Z(-HD), 4.15, H / 2, 0.08);
    r.solid(this.X(6.2), FY, this.Z(-HD), 4.15, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.5), FY, this.Z(-HD), 2.4, 1.1, 0.15, DARK);
      k.box(this.X(s * 4.5), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, DARK);
      pane(r.ext, this.X(s * 4.5), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'radio-glass');
      r.window(this.X(s * 4.5), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.5), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'radio-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8dee2, true);
    for (const u of [-6, 0, 6]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // ON AIR lamp above the desk + glowing desk strip
    this.onAirMat = mats.unique({ color: 0x330000, emissive: RED, emissiveIntensity: 0.25, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.42, 0.12), this.onAirMat);
    lamp.position.set(this.deskPos.x, FY + H - 0.5, this.deskPos.z - 1.2); lamp.name = 'radio-onair'; r.group.add(lamp);
    this.deskGlowMat = mats.unique({ color: 0x10242a, emissive: CYAN, emissiveIntensity: 0.7, roughness: 0.4 });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.06, 0.14), this.deskGlowMat);
    strip.position.set(this.deskPos.x, FY + 1.16, this.deskPos.z - 0.55); strip.name = 'radio-desk-glow'; r.group.add(strip);
    // ---- mixing desk: body, turntables, mic boom, faders as one InstancedMesh ----
    const dx = this.deskPos.x, dz = this.deskPos.z;
    k.box(dx, FY, dz, 3.8, 1.05, 1.1, STEEL_D);
    k.box(dx, FY + 1.05, dz, 4.0, 0.06, 1.3, PANEL);
    r.solid(dx, FY, dz, 1.9, 0.52, 0.55);
    for (const s of [-1, 1]) {
      k.prism(dx + s * 1.25, FY + 1.16, dz - 0.25, 0.32, 0.06, 0x101418, 16); // turntable platter
      k.prism(dx + s * 1.25, FY + 1.2, dz - 0.25, 0.09, 0.1, COLS[s < 0 ? 0 : 1], 10); // label
      k.box(dx + s * 1.25, FY + 1.1, dz + 0.32, 0.4, 0.12, 0.08, STEEL); // tonearm
    }
    k.box(dx - 0.3, FY + 1.12, dz + 0.1, 0.5, 0.08, 0.3, 0x1a2228); // keyboard pad
    k.box(dx + 1.55, FY + 1.12, dz, 0.16, 0.16, 0.16, RED, 0, 1.2); // cue button
    k.box(dx, FY + 1.05, dz - 0.55, 0.12, 0.9, 0.12, STEEL_D); // mic boom stand
    k.box(dx + 0.3, FY + 1.95, dz - 0.45, 0.9, 0.07, 0.07, STEEL); // boom arm
    k.prism(dx + 0.65, FY + 2.0, dz - 0.45, 0.09, 0.2, 0x14181c, 8); // talk mic
    const faders = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 0.05, 0.3), mats.std({ roughness: 0.5 }), 48);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < 48; i++) {
      dummy.position.set(dx - 1.7 + (i % 12) * 0.31, FY + 1.12, dz + 0.28 + Math.floor(i / 12) * 0.06);
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      faders.setMatrixAt(i, dummy.matrix);
      faders.setColorAt(i, col.setHex(COLS[i % COLS.length]));
    }
    faders.name = 'radio-faders'; faders.instanceMatrix.needsUpdate = true;
    if (faders.instanceColor) faders.instanceColor.needsUpdate = true;
    r.group.add(faders);
    r.lamp(dx, FY + 2.3, dz, 3.8);
    r.look(dx, FY, dz + 1.6, Math.PI);
    // ---- glassed presenter booth (north-east) ----
    k.box(this.X(6.5), FY, this.Z(-4.4), 4.2, 0.12, 3.4, STEEL_D);
    k.box(this.X(4.5), FY, this.Z(-4.4), 0.1, 2.2, 3.4, STEEL_D);
    k.box(this.X(8.5), FY, this.Z(-4.4), 0.1, 2.2, 3.4, STEEL_D);
    k.box(this.X(6.5), FY + 2.2, this.Z(-4.4), 4.2, 0.1, 3.4, STEEL_D);
    r.glass(this.X(6.5), FY, this.Z(-2.75), 4.2, 2.2, 0.05);
    k.box(this.X(6.5), FY, this.Z(-5.9), 1.6, 1.05, 0.8, WOOD); // booth desk
    k.box(this.X(6.5), FY + 1.05, this.Z(-5.9), 1.7, 0.05, 0.9, STEEL);
    r.solid(this.X(6.5), FY, this.Z(-5.9), 0.8, 0.52, 0.4);
    r.lamp(this.X(6.5), FY + 2.4, this.Z(-4.4), 3.2);
    r.seat(this.X(6.5), FY, this.Z(-5.0), Math.PI);
    // ---- news desk (west) ----
    k.box(this.X(-8), FY, this.Z(-1.5), 3.2, 1.05, 0.8, WOOD);
    k.box(this.X(-8), FY + 1.05, this.Z(-1.5), 3.4, 0.05, 0.95, 0x8a6a42);
    for (let i = 0; i < 3; i++) k.box(this.X(-8.8 + i * 0.8), FY + 1.1, this.Z(-1.5), 0.6, 0.03, 0.42, 0xf4f0e0, -0.15 * i);
    r.solid(this.X(-8), FY, this.Z(-1.5), 1.6, 0.52, 0.4);
    r.lamp(this.X(-8), FY + 2.2, this.Z(-1.5), 3.4);
    r.look(this.X(-8), FY, this.Z(-0.8), 0);
    // ---- transmitter room (south-east): racks + antenna gauges ----
    k.box(this.txPos.x, FY, this.txPos.z, 3.4, 1.05, 0.9, STEEL_D);
    k.box(this.txPos.x, FY + 1.05, this.txPos.z, 3.6, 0.06, 1.1, STEEL);
    for (let i = 0; i < 4; i++) {
      k.box(this.txPos.x - 1.3 + i * 0.85, FY + 1.1, this.txPos.z - 0.3, 0.6, 0.5, 0.35, [GREEN, AMBER, RED, CYAN][i], 0, 0.8);
      k.box(this.txPos.x - 1.3 + i * 0.85, FY + 1.65, this.txPos.z + 0.45, 0.7, 0.02, 0.3, 0x1a2228);
    }
    r.solid(this.txPos.x, FY, this.txPos.z, 1.7, 0.52, 0.45);
    r.lamp(this.txPos.x, FY + 2.4, this.txPos.z, 3.6);
    r.look(this.txPos.x, FY, this.txPos.z - 1.6, 0);
    for (let i = 0; i < 4; i++) {
      const zz = this.Z(-4.2 + i * 1.6);
      k.prism(this.X(9.85), FY + 2.1, zz, 0.34, 0.09, STEEL, 12);
      k.box(this.X(9.85), FY + 2.1, zz, 0.62, 0.62, 0.03, 0x10181e);
      const needle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.5, 0.02), mats.std({ color: RED, emissive: RED, emissiveIntensity: 0.7 }));
      needle.geometry.translate(0, 0.25, 0);
      needle.position.set(this.X(9.88), FY + 1.85, zz); needle.name = `radio-gauge-${i}`;
      r.group.add(needle); this.needles.push(needle);
    }
    // ---- green-room sofa + fridge (south-west) ----
    k.box(this.fridgePos.x, FY, this.fridgePos.z, 1.0, 1.9, 0.7, STEEL);
    k.box(this.fridgePos.x, FY + 1.9, this.fridgePos.z, 1.05, 0.05, 0.75, CYAN, 0, 0.9);
    r.solid(this.fridgePos.x, FY, this.fridgePos.z, 0.5, 0.95, 0.35);
    k.box(this.X(-7.6), FY, this.Z(2.2), 3.2, 0.45, 1.0, 0x9a3a5a); // sofa base
    k.box(this.X(-7.6), FY + 0.45, this.Z(2.65), 3.2, 0.55, 0.25, 0x8a3450); // backrest
    k.box(this.X(-8.9), FY + 0.45, this.Z(2.2), 0.3, 0.55, 1.0, 0x8a3450);
    k.box(this.X(-6.3), FY + 0.45, this.Z(2.2), 0.3, 0.55, 1.0, 0x8a3450);
    k.lump(this.X(-8.2), FY + 0.45, this.Z(2.2), 0.3, 0.18, 0.3, AMBER);
    k.lump(this.X(-7.0), FY + 0.45, this.Z(2.2), 0.3, 0.18, 0.3, CYAN);
    r.seat(this.X(-8.2), FY + 0.45, this.Z(2.2), Math.PI);
    r.seat(this.X(-7.0), FY + 0.45, this.Z(2.2), Math.PI);
    // ---- playlist wall (east) ----
    this.screenTex = canvasTex(512, 320, () => {});
    const sm = new THREE.MeshStandardMaterial({ map: this.screenTex, emissiveMap: this.screenTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.4 });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.6), sm);
    scr.position.set(this.X(9.82), FY + 1.5, this.Z(-0.5)); scr.rotation.y = -Math.PI / 2; scr.name = 'radio-playlist'; r.group.add(scr);
    k.box(this.X(9.9), FY + 1.5, this.Z(-0.5), 0.08, 2.8, 4.6, STEEL_D);
    this.screenCtx = this.screenTex.image.getContext('2d') as CanvasRenderingContext2D;
    this.drawPlaylist(0);
    r.look(this.X(9.3), FY, this.Z(-0.5), -Math.PI / 2);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), CYAN);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(6.5), y: FY, z: this.Z(-5.0), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Radio@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a4450);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, CYAN); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, CYAN); }
    roomShell(r, ex, 0x8a7a92, false, 3);
    ex.flush(r.ext, 'radio-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#08141c'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#27d8e8'; g.shadowBlur = 16; g.fillStyle = '#d8fbff'; g.fillText('BAYLINE FM  104.7', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'radio-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind });
    return m;
  }

  private buildPeople() {
    this.person(true, this.X(6.5), this.Z(-5.0), Math.PI, 'sit', 'presenter'); // in the booth, at the mic
    this.person(false, this.deskPos.x - 0.9, this.deskPos.z + 1.3, Math.PI, 'idle', 'engineer');
    this.person(true, this.deskPos.x + 0.9, this.deskPos.z + 1.3, Math.PI, 'idle', 'engineer');
    this.person(false, this.X(-8.2), this.Z(2.2), Math.PI, 'sit', 'listener');
    this.person(true, this.X(-7.0), this.Z(2.2), Math.PI, 'sit', 'listener');
    this.person(false, this.X(-1.5), this.Z(-4.6), 0, 'idle', 'listener');
    this.person(true, this.X(2.5), this.Z(4.4), Math.PI, 'idle', 'listener');
  }

  private drawPlaylist(t: number) {
    const g = this.screenCtx; if (!g) return;
    g.fillStyle = '#08141e'; g.fillRect(0, 0, 512, 320);
    g.fillStyle = '#7fe8f0'; g.font = 'bold 26px monospace'; g.textAlign = 'left';
    g.fillText(this.shift ? 'ON AIR - LIVE SHOW' : 'BAYLINE FM 104.7', 18, 36);
    g.font = '18px monospace';
    TRACKS.forEach((name, i) => {
      g.fillStyle = this.request && this.request.sel === i ? '#ffd76a' : i % 2 ? '#9ac8d8' : '#5a7a88';
      g.fillText(`${i + 1}. ${name}${this.request && this.request.target === i ? '  <== REQUEST' : ''}`, 18, 74 + i * 32);
    });
    g.fillStyle = '#ff6a5a';
    g.fillText(this.shift ? `hits ${this.shift.hits}/8   misses ${this.shift.misses}/3` : 'now playing: salt air waltz', 18, 306);
    void t;
    this.screenTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      if (p.kind === 'presenter') p.model.object.rotation.y = Math.PI + Math.sin(t * 1.4 + p.phase) * 0.12;
      else if (p.kind === 'engineer') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.8 + p.phase) * 0.2;
      else p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.0015;
    }
    if (near) for (let i = 0; i < this.needles.length; i++) this.needles[i].rotation.z = Math.sin(t * 0.9 + i * 1.3) * 0.7 + (this.shift ? Math.sin(t * 3.1 + i) * 0.2 : 0);
    const night = this.game.gfx.night;
    this.onAirMat.emissiveIntensity = this.shift ? 2.2 + Math.sin(t * 6) * 0.8 : 0.25 + night * 0.5;
    this.deskGlowMat.emissiveIntensity = 0.6 + night * 0.8 + (this.shift ? 0.6 : 0);
    this.screenTimer -= dt;
    if (this.screenTimer <= 0 && near) { this.screenTimer = 0.5; this.drawPlaylist(t); }
  }

  private newZone() {
    if (!this.shift) return;
    const w = 0.14 + Math.random() * 0.08;
    const lo = 0.15 + Math.random() * (0.7 - w);
    this.shift.zoneLo = lo; this.shift.zoneHi = lo + w;
  }

  private sweepPos(): number {
    if (!this.shift) return 0;
    const ph = (this.shift.elapsed * 0.6) % 2;
    return ph < 1 ? ph : 2 - ph;
  }

  private startShift() {
    this.shift = { left: 300, hits: 0, misses: 0, elapsed: 0, zoneLo: 0.4, zoneHi: 0.58 };
    this.pTitle.textContent = 'ON AIR - BAYLINE FM';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'YOU ARE ON AIR', small: 'Hit E in the green zone 8 times - 3 misses ends the show' });
  }

  private endShift(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok && this.shift) {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'on-air shift' });
      this.game.bus.emit('toast', { big: 'SHOW LIVE - DONE', small: `8 hits kept it live: ${pay} dollars` });
    } else if (this.shift && this.shift.misses >= 3) {
      this.game.bus.emit('toast', { big: 'SHOW CUT', small: 'Three misses - the transmitter dumped you. No pay.' });
    } else if (this.shift && this.shift.hits > 0) {
      this.game.bus.emit('toast', { big: 'SHOW ENDED', small: `Only ${this.shift.hits}/8 hits - no pay` });
    }
    this.shift = null;
  }

  private startRequest() {
    this.request = { step: 0, target: Math.floor(Math.random() * TRACKS.length), sel: 0, hold: 0 };
    this.pTitle.textContent = 'REQUEST LINE';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'REQUEST LINE', small: 'A/D pick a track, hold E 1 s to play it - 50 dollars each' });
  }

  private updateRequest(dt: number) {
    if (!this.request) return;
    if (this.game.input.pressed('KeyA')) this.request.sel = (this.request.sel + TRACKS.length - 1) % TRACKS.length;
    if (this.game.input.pressed('KeyD')) this.request.sel = (this.request.sel + 1) % TRACKS.length;
    const body = `REQUEST ${this.request.step + 1}/3 - play: ${TRACKS[this.request.target]} - selected: ${TRACKS[this.request.sel]} - hold E ${(this.request.hold / 1 * 100).toFixed(0)}%`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.min(100, this.request.hold * 100)}%`;
    this.pZone.style.display = 'none';
    if (this.game.input.down('KeyE')) {
      this.request.hold += dt;
      if (this.request.hold >= 1) {
        if (this.request.sel === this.request.target) {
          this.request.step++;
          this.game.bus.emit('cash', { amount: 50, reason: 'request line' });
          this.game.bus.emit('toast', { big: 'REQUEST PLAYED', small: `${TRACKS[this.request.target]} - 50 dollars` });
          if (this.request.step >= 3) {
            this.panel.style.display = 'none'; this.request = null; this.lastBody = '';
            this.game.bus.emit('toast', { big: 'LINE CLEAR', small: 'All 3 requests played - 150 dollars earned' });
            return;
          }
          this.request.target = Math.floor(Math.random() * TRACKS.length);
          this.request.sel = 0; this.request.hold = 0;
        } else {
          this.game.bus.emit('toast', { big: 'WRONG TRACK', small: `${TRACKS[this.request.sel]} was not the request - reset` });
          this.request.hold = 0; this.request.sel = 0;
        }
      }
    } else this.request.hold = Math.max(0, this.request.hold - dt * 2);
  }

  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (pd < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#27d8e8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) {
      if (pd > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      this.shift.elapsed += dt; this.shift.left -= dt;
      if (this.shift.left <= 0) { this.endShift(false); return; }
      const pos = this.sweepPos();
      this.pFill.style.width = `${(pos * 100).toFixed(1)}%`;
      this.pZone.style.display = 'block';
      this.pZone.style.left = `${(this.shift.zoneLo * 100).toFixed(1)}%`;
      this.pZone.style.width = `${((this.shift.zoneHi - this.shift.zoneLo) * 100).toFixed(1)}%`;
      const body = `hits ${this.shift.hits}/8 - misses ${this.shift.misses}/3 - ${Math.ceil(this.shift.left)} s - E in the green`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      if (this.game.input.pressed('KeyE') && this.dist(this.deskPos.x, this.deskPos.z + 1.6) < 2.8) {
        if (pos >= this.shift.zoneLo && pos <= this.shift.zoneHi) {
          this.shift.hits++; this.newZone();
          if (this.shift.hits >= 8) { this.endShift(true); return; }
        } else {
          this.shift.misses++;
          this.game.bus.emit('toast', { big: 'OFF AIR BLIP', small: `The sweep was at ${Math.round(pos * 100)}% - wait for the green` });
          if (this.shift.misses >= 3) { this.endShift(false); return; }
        }
      }
      this.hint.style.opacity = '0';
      return;
    }
    if (this.request) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.dist(this.txPos.x, this.txPos.z - 1.6) > 3.2) {
        this.panel.style.display = 'none'; this.request = null; this.hint.style.opacity = '0';
        this.game.bus.emit('toast', { big: 'REQUEST LINE DROPPED', small: 'You walked away from the transmitter' });
        return;
      }
      this.updateRequest(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE FM - OFF AIR (06:00-24:00)';
      this.hint.style.opacity = pd < 60 ? '1' : '0';
      return;
    }
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z + 1.6) < 2.8;
    const nearTx = this.dist(this.txPos.x, this.txPos.z - 1.6) < 3.0;
    const nearFridge = this.dist(this.fridgePos.x, this.fridgePos.z + 0.9) < 2.3;
    this.hint.textContent = nearDesk ? 'E - Take the mic: 5-min on-air shift (8 hits, 150-300 dollars)'
      : nearTx ? 'E - Request line: 3 tracks, 50 dollars each'
      : nearFridge ? 'E - Green-room snack - 5 dollars, +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDesk) this.startShift();
    else if (nearTx) this.startRequest();
    else if (nearFridge) {
      if (this.game.time < this.snackCdUntil) this.game.bus.emit('toast', { big: 'GREEN ROOM', small: 'Snack fridge is resting - try again in a moment' });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'GREEN ROOM', small: 'A snack is 5 dollars' });
      else {
        this.snackCdUntil = this.game.time + 30;
        this.game.bus.emit('cash', { amount: -5, reason: 'green-room snack' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'SNACK BREAK', small: '+10 HP - back on air in 30 s' });
      }
    }
  }
}
