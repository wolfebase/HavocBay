/**
 * Aquarius waterpark: 26 x 14 m walk-in pavilion at (246, 205), north door
 * (246, 197) facing -z, ground y 0. Room / INTERIORS pattern (id 'waterpark').
 * The fun is: the gate is the wave - a slide only counts while the wave gate
 * is open, so you ride on the open gate, not on the queue. The gate cycles
 * (closed 5 s, open 7 s); starting a slide while it is shut costs a 10 s
 * wait, and a slide that finishes while the gate is shut does not count.
 * 4 gate rides bank PAY.job. Inside: wave pool, two rideable slides, a
 * lazy river, splash deck, snack counter. Open 10:00-22:00. Slide pass
 * 10 dollars (4 rides), clean landing 25, wave balance 20 s up pays 50,
 * ice cream 8 dollars (+20 HP).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { charge } from '../core/Wallet';

const CX = 246, CZ = 205;
const W = 26, D = 14, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const TILE = 0x5fb8c8, TILE_D = 0x3f8fa8, SAND = 0xe8d8a8, WHITE = 0xf0f4f6;
const PINK = 0xff5a8a, ORANGE = 0xff8a3a, TEAL = 0x14b8b0, YEL = 0xffd23f;
const POOL_Y = FY + 0.34;
const SLIDE_FEE = 10, RIDE_PAY = 25, SNACK_PRICE = 8, WAVE_PAY = 50, WAVE_GOAL = 20, WAVE_TIME = 60;
const GATE_CYCLE = 12.5, GATE_OPEN_AT = 5, GATE_OPEN_TIL = 12, GATE_WAIT = 10;
const NEAR = 600;

interface Person { model: CharacterModel; phase: number; kind: 'guard' | 'wade' | 'queue' | 'lounge' | 'desk'; s: number; baseX: number; baseZ: number; }
interface Path { pts: THREE.Vector3[]; cum: number[]; len: number; }
type Mode = 'none' | 'wait' | 'climb' | 'slide' | 'wave';

export class RoomWaterpark implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private waveMat: THREE.ShaderMaterial | null = null;
  private gateMat!: THREE.MeshStandardMaterial;
  private gate: THREE.Mesh | null = null;
  private people: Person[] = [];
  private rings!: InstBatch;
  private ringHome: { x: number; z: number; ph: number }[] = [];
  private splash!: THREE.Points;
  private splashPos: Float32Array = new Float32Array(0);
  private splashVel: Float32Array = new Float32Array(0);
  private straight!: Path; private spiral!: Path;
  private entryStraight = { x: CX + 10.5, z: CZ - 3.5 };
  private entrySpiral = { x: CX + 5.5, z: CZ - 2.6 };
  private snackPos = { x: CX - 9.5, z: CZ + 5.6 };
  private wavePos = { x: CX - 6.5, z: CZ + 4.2 };
  private mode: Mode = 'none';
  private slidePath: Path | null = null;
  private slideS = 0; private bank = 0; private climbT = 0; private waitT = 0;
  private ridesLeft = 0; private rides = 0; private gateRides = 0;
  private gateOpen = false; private gateOpenAtStart = false;
  private waveT = 0; private waveUp = 0; private waveBal = 0; private wavePaid = false;
  private snackCd = 0;
  private visible = false; private dimmed = false;
  private disposed = false;
  private cars: Vehicle[] = [];
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).waterpark = this;
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'width:420px;max-width:86vw;background:rgba(6,28,44,.92);border:1px solid #14b8b0;border-radius:10px;padding:12px 16px;color:#d8f8ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(20,184,176,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7feef0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#14b8b0,#ffd23f)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0a2530;border:1px solid #14b8b0;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    try { game.hud.region('bc').append(this.panel); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.panel); }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.build();
    this.buildPeople();
    this.spawnKerbCar();
  }

  busy() { return this.mode !== 'none'; }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      swimmers: this.people.length, rides: this.rides, ridesLeft: this.ridesLeft,
      gate: this.gateOpen ? 'open' : 'shut', gateRides: this.gateRides,
      mode: this.mode, waveUp: +this.waveUp.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private makePath(pts: THREE.Vector3[]): Path {
    const cum = [0]; let len = 0;
    for (let i = 1; i < pts.length; i++) { len += pts[i].distanceTo(pts[i - 1]); cum.push(len); }
    return { pts, cum, len };
  }
  private sample(path: Path, s: number, out: THREE.Vector3, outYaw: number[]) {
    s = Math.max(0, Math.min(path.len, s));
    let i = 1; while (i < path.cum.length - 1 && path.cum[i] < s) i++;
    const t = (s - path.cum[i - 1]) / Math.max(0.001, path.cum[i] - path.cum[i - 1]);
    out.lerpVectors(path.pts[i - 1], path.pts[i], t);
    const d = new THREE.Vector3().subVectors(path.pts[i], path.pts[i - 1]);
    outYaw[0] = Math.atan2(d.x, d.z);
  }

  /** Gate openness 0..1 from the cycle clock: shut 5 s, open 7 s, 1 s ramps. */
  private gatePhase(): number {
    const c = this.game.time % GATE_CYCLE;
    if (c < GATE_OPEN_AT - 1) return 0;
    if (c < GATE_OPEN_AT) return (c - (GATE_OPEN_AT - 1));
    if (c < GATE_OPEN_TIL - 1) return 1;
    if (c < GATE_OPEN_TIL) return 1 - (c - (GATE_OPEN_TIL - 1));
    return 0;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'waterpark-root'; this.root = root;
    this.game.gfx.scene.add(root);
    const r = new Room('Aquarius', this.game.world, root, 0x9fe8ff);
    this.room = r;
    const k = r.kit;
    this.gateMat = mats.unique({ color: 0x0a3a44, emissive: 0x2ae8ff, emissiveIntensity: 0.4, roughness: 0.3 });
    this.straight = this.makePath([
      new THREE.Vector3(this.X(10.5), FY + 4.6, this.Z(-3.5)),
      new THREE.Vector3(this.X(10.5), FY + 3.1, this.Z(-1)),
      new THREE.Vector3(this.X(8.2), FY + 1.7, this.Z(2.4)),
      new THREE.Vector3(this.X(4), FY + 0.7, this.Z(4.2)),
      new THREE.Vector3(this.X(-1), FY + 0.42, this.Z(4.0)),
      new THREE.Vector3(this.X(-2.6), FY + 0.42, this.Z(3.2)),
    ]);
    const sp: THREE.Vector3[] = [];
    for (let i = 0; i <= 28; i++) {
      const a = i / 28 * Math.PI * 4 + 0.4;
      sp.push(new THREE.Vector3(this.X(5.5 + Math.cos(a) * 2.4), FY + 4.6 - (i / 28) * 4.1, this.Z(-0.5 + Math.sin(a) * 2.4)));
    }
    sp.push(new THREE.Vector3(this.X(3.2), FY + 0.5, this.Z(2.6)), new THREE.Vector3(this.X(-1), FY + 0.42, this.Z(3.4)), new THREE.Vector3(this.X(-2.6), FY + 0.42, this.Z(3.0)));
    this.spiral = this.makePath(sp);
    for (let i = 0; i < 26; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, i % 2 ? TILE : TILE_D, 0, 0, 8);
    for (let i = 0; i < 10; i++) for (let j = 0; j < 4; j++)
      k.box(this.X(2.5 + i * 1.0), FY + 0.02, this.Z(4.6 + j * 1.0), 1, 0.02, 1, SAND, 0, 0, 8);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xe8f4f8);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, 1.1, D, TEAL);
      k.box(this.X(s * HW), FY + 3.5, CZ, 0.15, 0.7, D, TEAL);
      pane(r.ext, this.X(s * HW), FY + 1.1, CZ, 0.03, 2.4, D - 0.3, `aquarius-glass-${s}`);
      r.window(this.X(s * HW), FY + 2.3, CZ, s, 0, HD);
      r.impostor(glowPanel(this.X(s * HW) + s * 0.25, FY + 1.1, CZ, 0.03, 2.4, D - 0.3, 0x9fe8ff, `aquarius-imp-${s}`));
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    k.box(this.X(-6.2), FY, this.Z(-HD), 6.8, H, 0.15, 0xe8f4f8);
    k.box(this.X(6.2), FY, this.Z(-HD), 6.8, H, 0.15, 0xe8f4f8);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.4, H - 2.7, 0.15, 0xe8f4f8);
    r.solid(this.X(-6.2), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(this.X(6.2), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.2, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.7), FY, this.Z(-HD), 1.8, 1.1, 0.15, 0xe8f4f8);
      k.box(this.X(s * 4.7), FY + 2.5, this.Z(-HD), 1.8, H - 2.5, 0.15, 0xe8f4f8);
      pane(r.ext, this.X(s * 4.7), FY + 1.1, this.Z(-HD), 1.8, 1.4, 0.03, `aquarius-north-${s}`);
      r.window(this.X(s * 4.7), FY + 1.8, this.Z(-HD), 0, -1, 0.9);
    }
    r.ceiling(-HW, -HD, HW, HD, FY + H, 0xd8f0f8);
    k.box(this.X(-6.5), FY, CZ, 9.4, 0.3, 8.4, 0x2a7a9a);
    k.box(this.X(-6.5), FY + 0.3, CZ, 9.0, 0.06, 8.0, 0x3aa8c8, 0, 0.4);
    r.solid(this.X(-6.5), FY, CZ, 4.7, 0.15, 4.2);
    this.waveMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'uniform float uTime; varying vec2 vUv; void main(){ vUv = uv; vec3 p = position; p.y += sin(uv.x*18.8 + uTime*2.2)*0.16 + cos(uv.y*12.6 + uTime*1.7)*0.13; gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.0); }',
      fragmentShader: 'uniform float uTime; varying vec2 vUv; void main(){ float w = sin(vUv.x*22.0 + uTime*2.4)*0.5+0.5; float w2 = sin(vUv.y*16.0 - uTime*1.9)*0.5+0.5; vec3 c = mix(vec3(0.05,0.45,0.62), vec3(0.35,0.85,0.95), w*0.5+w2*0.5); c += vec3(0.9,1.0,1.0)*pow(w*w2, 5.0)*0.8; gl_FragColor = vec4(c, 0.88); }',
    });
    const wave = new THREE.Mesh(new THREE.PlaneGeometry(9, 8, 24, 18).rotateX(-Math.PI / 2), this.waveMat);
    wave.position.set(this.X(-6.5), POOL_Y, CZ); wave.name = 'aquarius-wave'; r.group.add(wave);
    // wave gate: one bar across the pool mouth, lit by the shared gate material
    this.gate = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.55, 0.4), this.gateMat);
    this.gate.name = 'aquarius-gate'; this.gate.position.set(this.X(-6.5), POOL_Y + 0.35, this.Z(4.3)); this.gate.castShadow = false;
    r.group.add(this.gate);
    // pool lamp poles (heads use the same unique gate material)
    for (const dx of [-4.4, 4.4]) for (const dz of [-3.9, 3.9]) {
      k.box(this.X(-6.5 + dx), FY, this.Z(dz), 0.14, 2.6, 0.14, 0x8a9aa4);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.3, 0.55), this.gateMat);
      head.position.set(this.X(-6.5 + dx), FY + 2.75, this.Z(dz)); head.name = 'aquarius-pool-lamp'; r.group.add(head);
    }
    k.box(CX + 1, FY, this.Z(-5.6), 20, 0.22, 1.6, 0x2a7a9a);
    k.box(CX + 1, FY + 0.22, this.Z(-5.6), 19.6, 0.04, 1.4, 0x4ab8d8, 0, 0.5);
    r.solid(CX + 1, FY, this.Z(-5.6), 10, 0.11, 0.8);
    for (let i = 0; i < 8; i++) {
      const x = this.X(3.4 + (i % 4) * 2.4), z = this.Z(4.7 + Math.floor(i / 4) * 1.7);
      k.prism(x, FY + 0.02, z, 0.09, 0.22, 0x9ab8c4, 6);
      k.lump(x, FY + 0.26, z, 0.14, 0.08, 0.14, 0x7fe8f0, 0, 1.2);
    }
    for (let i = 0; i < 4; i++) {
      const x = this.X(7 + i * 2.1), z = this.Z(5.6);
      k.box(x, FY + 0.12, z, 1.6, 0.24, 0.6, [PINK, YEL, ORANGE, TEAL][i], Math.PI / 2);
      k.box(x, FY + 0.36, z - 0.3, 1.6, 0.2, 0.25, [PINK, YEL, ORANGE, TEAL][i], Math.PI / 2);
      r.solid(x, FY, z, 0.8, 0.12, 0.3);
    }
    this.flume(k, this.straight, PINK);
    this.flume(k, this.spiral, ORANGE);
    for (const [path, sx, sz] of [[this.straight, 10.5, -3.5], [this.spiral, 5.5, -2.6]] as [Path, number, number][]) {
      const tx = this.X(sx), tz = this.Z(sz);
      k.prism(tx - 0.7, FY, tz - 0.7, 0.12, FY + 4.6 - FY, WHITE, 6);
      k.prism(tx + 0.7, FY, tz - 0.7, 0.12, 4.6, WHITE, 6);
      k.prism(tx - 0.7, FY, tz + 0.7, 0.12, 4.6, WHITE, 6);
      k.prism(tx + 0.7, FY, tz + 0.7, 0.12, 4.6, WHITE, 6);
      k.box(tx, FY + 4.6, tz, 2.0, 0.12, 2.0, WHITE);
      k.box(tx - 1.0, FY, tz, 0.12, 1.2, 0.12, TEAL, 0); k.box(tx + 1.0, FY, tz, 0.12, 1.2, 0.12, TEAL, 0);
      k.box(tx, FY + 1.2, tz, 2.0, 0.08, 0.3, TEAL);
      r.solid(tx, FY, tz, 1.0, 2.3, 1.0);
    }
    const twX = this.X(1.4), twZ = this.Z(5.4);
    for (const [dx, dz] of [[-0.9, -0.7], [0.9, -0.7], [-0.9, 0.7], [0.9, 0.7]] as [number, number][]) k.box(twX + dx, FY, twZ + dz, 0.16, 3.1, 0.16, 0x8a6a3a);
    k.box(twX, FY + 3.1, twZ, 2.4, 0.12, 1.8, 0xcfc4ac);
    k.box(twX, FY + 3.55, twZ, 2.6, 0.1, 2.0, PINK);
    k.prism(twX, FY + 4.2, twZ, 0.5, 0.3, YEL, 8, 1.4);
    r.solid(twX, FY, twZ, 1.2, 1.5, 0.9);
    for (let i = 0; i < 5; i++) {
      const z = this.Z(-4.5 + i * 2.0);
      k.box(this.X(HW - 0.35), FY, z, 0.12, 1.6, 0.8, 0x9ab8c4);
      k.box(this.X(HW - 0.35), FY + 1.5, z, 0.12, 0.08, 0.8, [WHITE, PINK, YEL, TEAL, ORANGE][i], 0, 0.6);
      r.solid(this.X(HW - 0.35), FY, z, 0.06, 0.8, 0.4);
    }
    k.box(this.snackPos.x, FY, this.snackPos.z, 3.4, 0.9, 0.8, WHITE);
    k.box(this.snackPos.x, FY + 0.9, this.snackPos.z, 3.6, 0.08, 0.9, TEAL, 0, 0.8);
    for (let i = 0; i < 4; i++) k.lump(this.snackPos.x - 1.2 + i * 0.8, FY + 1.02, this.snackPos.z, 0.14, 0.12, 0.14, [PINK, YEL, ORANGE, TEAL][i], 0, 1.0);
    r.solid(this.snackPos.x, FY, this.snackPos.z, 1.7, 0.45, 0.4);
    r.lamp(this.X(-6.5), FY + H - 0.3, CZ, 5);
    r.lamp(this.X(5.5), FY + H - 0.3, this.Z(0), 5);
    r.lamp(this.X(0), FY + H - 0.3, this.Z(5.4), 4.5);
    r.lamp(this.snackPos.x, FY + H - 0.3, this.snackPos.z, 3.5);
    r.lamp(this.X(10.5), FY + H - 0.3, this.Z(-3.5), 4);
    r.panel(this.X(-3), FY + H, this.Z(-3), 1.6, 0.9, 4.5);
    r.panel(this.X(8), FY + H, this.Z(3), 1.6, 0.9, 4.5);
    this.rings = inst.batch('hoopThick', 12, { owner: r.group, base: new THREE.Matrix4().makeRotationX(Math.PI / 2).scale(new THREE.Vector3(0.55, 0.55, 0.55)) });
    this.rings.name = 'aquarius-rings';
    for (let i = 0; i < 12; i++) {
      const inPool = i < 6, inRiver = i >= 6 && i < 10;
      this.ringHome.push({
        x: inPool ? this.X(-10 + (i % 3) * 3.4) : inRiver ? this.X(-8 + (i - 6) * 5.4) : this.X(3.6 + (i - 10) * 4.2),
        z: inPool ? this.Z(-3 + Math.floor(i / 3) * 6) : inRiver ? this.Z(-5.6) : this.Z(5.4),
        ph: i * 1.31,
      });
      this.rings.setColorAt(i, this.col.setHex([PINK, YEL, ORANGE, TEAL][i % 4]));
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    const N = 120;
    this.splashPos = new Float32Array(N * 3); this.splashVel = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { this.splashPos[i * 3] = this.X(3.4 + (i % 4) * 2.4); this.splashPos[i * 3 + 1] = FY + 0.3; this.splashPos[i * 3 + 2] = this.Z(4.7 + Math.floor(i / 4) % 2 * 1.7); this.splashVel.set([(Math.random() - 0.5) * 1.2, 2.2, (Math.random() - 0.5) * 1.2], i * 3); }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.splashPos, 3));
    this.splash = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xbdf4ff, size: 0.12, transparent: true, opacity: 0.85, depthWrite: false }));
    this.splash.name = 'aquarius-splash'; r.group.add(this.splash);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.6, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.snackPos.x + 1, y: FY, z: this.snackPos.z, yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Aquarius@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // Exterior: turquoise pavilion front with a wave arch porch over the north door.
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, TEAL);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, PINK); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, PINK); }
    const pz = this.Z(-HD) - 0.45;
    for (const s of [-1, 1]) ex.box(CX + s * 4.4, FY, pz, 0.55, 4.4, 0.55, TEAL);
    ex.box(CX, FY + 4.4, pz, 9.4, 0.55, 0.6, TEAL);
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * Math.PI;
      const sx = CX + Math.cos(a) * 4.4, sy = FY + 4.4 + Math.sin(a) * 1.15;
      ex.boxC(sx, sy, pz - 0.1, 1.5, 0.4, 0.5, i % 2 ? 0x9fe8ff : WHITE, 0, 0, a - Math.PI / 2);
    }
    for (let i = 0; i < 5; i++) ex.box(CX - 3.2 + i * 1.6, FY + 5.05 + (i % 2) * 0.22, pz, 0.7, 0.28, 0.5, YEL);
    for (const dx of [-9, -3, 3, 9]) ex.box(CX + dx, FY + H / 2, this.Z(-HD) - 0.18, 0.35, H - 0.4, 0.12, 0x2fd8e8);
    roomShell(r, ex, 0xe8f4f8, false, 2);
    ex.flush(r.ext, 'aquarius-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#06283a'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2ae8ff'; g.shadowBlur = 16; g.fillStyle = '#d8fbff'; g.fillText('AQUARIUS WATERPARK', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.6), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'aquarius-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    // PropKit front (at most 6): sign, stall, desk, lamp, floodlight, cones.
    props.add(root, 'sign', { x: CX, z: this.Z(-HD) - 1.6, rotY: Math.PI, text: 'AQUARIUS', color: TEAL });
    props.add(root, 'stall', { x: CX + 9.5, z: this.Z(-HD) - 2.2, rotY: Math.PI, text: 'ICE CREAM', color: PINK });
    props.add(root, 'desk', { x: CX - 9.5, z: this.Z(-HD) - 2.2, rotY: Math.PI, text: 'TICKETS' });
    props.add(root, 'lamp', { x: CX + 11.5, z: this.Z(-HD) - 1.0 });
    props.add(root, 'floodlight', { x: CX - 11.5, z: this.Z(-HD) - 1.0, rotY: Math.PI / 2 });
    props.add(root, 'cones', { x: CX - 11, z: this.Z(-HD) - 3.4, rotY: Math.PI / 2 });
  }

  private spawnKerbCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 6.5, 0.9, CZ - 15), Math.PI, TEAL);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* kerb car is dressing only */ }
  }

  private flume(k: DressKit, path: Path, color: number) {
    const tmp = new THREE.Vector3(); const yaw = [0];
    const step = 0.7; let s = 0;
    while (s < path.len) {
      const a = Math.min(path.len, s + step);
      this.sample(path, s, tmp, yaw);
      const a2 = new THREE.Vector3(); this.sample(path, a, a2, yaw);
      const mid = tmp.clone().add(a2).multiplyScalar(0.5);
      const dir = a2.clone().sub(tmp);
      const pitch = -Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
      const len = dir.length();
      k.boxC(mid.x, mid.y, mid.z, 1.1, 0.12, len, color, yaw[0], pitch);
      const px = Math.cos(yaw[0] + Math.PI / 2), pz = -Math.sin(yaw[0] + Math.PI / 2);
      k.boxC(mid.x + px * 0.58, mid.y + 0.16, mid.z + pz * 0.58, 0.12, 0.34, len, color, yaw[0], pitch);
      k.boxC(mid.x - px * 0.58, mid.y + 0.16, mid.z - pz * 0.58, 0.12, 0.34, len, color, yaw[0], pitch);
      s = a;
    }
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s, baseX: x, baseZ: z });
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(1.4), this.Z(4.6), Math.PI, 'idle', 'guard');
    this.person(true, this.X(-1.2), this.Z(-4.6), 0.5, 'idle', 'guard');
    for (let i = 0; i < 4; i++) this.person(i % 2 === 1, this.X(-10 + i * 3.2), this.Z(i % 2 ? 2.6 : -2.6), i * 1.1, 'idle', 'wade', i * 0.9);
    for (let i = 0; i < 3; i++) this.person(i % 2 === 0, this.X(9.4), this.Z(-4.2 + i * 0.9), -Math.PI / 2, 'walk', 'queue', i * 1.7);
    for (let i = 0; i < 3; i++) this.person(i % 2 === 1, this.X(7 + i * 2.1), this.Z(5.6), 0, 'idle', 'lounge', i * 2.1);
    this.person(false, this.snackPos.x + 1.2, this.snackPos.z - 0.4, Math.PI, 'idle', 'desk');
  }

  private tickRoom(t: number, dt: number) {
    if (this.waveMat) this.waveMat.uniforms.uTime.value = t;
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'wade') {
        p.model.object.position.y = FY + 0.12 + Math.sin(t * 1.8 + p.phase) * 0.07;
        p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.004;
      } else if (p.kind === 'queue') {
        p.s += dt * 0.5;
        p.model.object.position.set(this.X(9.4 + Math.sin(p.s + p.phase) * 0.3), FY, this.Z(-4.2 + (p.phase % 3) * 0.9 + Math.sin(p.s * 0.7) * 0.15));
      } else if (p.kind === 'lounge') {
        p.model.object.rotation.y = Math.sin(t * 0.3 + p.phase) * 0.15;
      } else if (p.kind === 'guard') {
        p.model.object.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.01;
      }
    }
    for (let i = 0; i < this.ringHome.length; i++) {
      const h = this.ringHome[i];
      this.dummy.position.set(h.x + Math.sin(t * 0.4 + h.ph) * 0.35, (i < 10 ? POOL_Y + 0.12 : FY + 0.12) + Math.sin(t * 1.6 + h.ph) * 0.05, h.z + Math.cos(t * 0.33 + h.ph) * 0.3);
      this.dummy.rotation.set(0, t * 0.3 + h.ph, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.rings.setMatrixAt(i, this.dummy.matrix);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    const pos = this.splashPos;
    for (let i = 0; i < pos.length / 3; i++) {
      pos[i * 3] += this.splashVel[i * 3] * dt;
      pos[i * 3 + 1] += this.splashVel[i * 3 + 1] * dt;
      pos[i * 3 + 2] += this.splashVel[i * 3 + 2] * dt;
      this.splashVel[i * 3 + 1] -= 6.5 * dt;
      if (pos[i * 3 + 1] < FY + 0.25) { pos[i * 3 + 1] = FY + 0.3; this.splashVel[i * 3] = (Math.random() - 0.5) * 1.2; this.splashVel[i * 3 + 1] = 2.2; this.splashVel[i * 3 + 2] = (Math.random() - 0.5) * 1.2; }
    }
    (this.splash.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private showPanel(title: string, fillPct: number, mark: number | null) {
    this.pTitle.textContent = title;
    this.pBody.textContent = this.lastHud;
    this.panel.style.display = 'block';
    this.pFill.style.width = `${Math.max(0, Math.min(100, fillPct)).toFixed(0)}%`;
    if (mark === null) this.pMark.style.display = 'none';
    else { this.pMark.style.display = 'block'; this.pMark.style.left = `${mark.toFixed(1)}%`; }
  }
  private hidePanel() { this.panel.style.display = 'none'; }

  private climbFrom = new THREE.Vector3();
  private startClimb(path: Path) {
    // Shut gate: riding costs a 10 s wait before the climb even starts.
    if (!this.gateOpen) {
      this.mode = 'wait'; this.waitT = GATE_WAIT; this.slidePath = path;
      this.game.player.frozen = true;
      this.showPanel('GATE SHUT', 0, null);
      this.game.bus.emit('toast', { big: 'WAVE GATE SHUT', small: `Wait ${GATE_WAIT} s for the gate` });
      return;
    }
    this.beginClimb(path);
  }
  private beginClimb(path: Path) {
    this.mode = 'climb'; this.slidePath = path; this.climbT = 0;
    this.climbFrom.copy(this.game.player.position);
    this.game.player.frozen = true;
    this.showPanel('CLIMBING THE LADDER', 0, null);
    this.game.bus.emit('toast', { big: 'CLIMBING UP', small: 'Ride at the top while the gate is open' });
  }

  private startSlide() {
    if (!this.slidePath) return;
    this.gateOpenAtStart = this.gateOpen;
    this.mode = 'slide'; this.slideS = 0; this.bank = 0;
    this.showPanel('SLIDE!', 0, null);
    this.game.bus.emit('toast', { big: this.gateOpenAtStart ? 'GATE OPEN - RIDE!' : 'GATE SHUT - RIDE DOES NOT COUNT', small: 'W faster, A/D bank - land straight for 25 dollars' });
  }

  private endSlide(clean: boolean) {
    this.mode = 'none'; this.rides++; this.ridesLeft = Math.max(0, this.ridesLeft - 1);
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(this.X(-3.4), FY, this.Z(3.2)));
    this.hidePanel();
    if (this.gateOpenAtStart) {
      this.gateRides++;
      if (this.gateRides >= 4) {
        this.gateRides = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'aquarius gate rides' });
        this.game.bus.emit('toast', { big: 'PARK BANKED!', small: `4 gate rides - +${PAY.job} dollars` });
        return;
      }
      this.game.bus.emit('toast', { big: 'GATE RIDE BANKED', small: `${this.gateRides}/4 gate rides - ${this.ridesLeft} rides left` });
    } else {
      this.game.bus.emit('toast', { big: 'SHUT GATE RIDE', small: 'Does not count - ride while the gate is open' });
      return;
    }
    if (clean) { this.game.bus.emit('cash', { amount: RIDE_PAY, reason: 'aquarius slide' }); this.game.bus.emit('toast', { big: 'CLEAN LANDING', small: `+${RIDE_PAY} dollars - ${this.ridesLeft} rides left` }); }
    else if (this.ridesLeft) this.game.bus.emit('toast', { big: 'SPLASH DOWN', small: `${this.ridesLeft} rides left on your pass` });
    else this.game.bus.emit('toast', { big: 'PASS USED UP', small: `Another pass is ${SLIDE_FEE} dollars` });
  }

  private updateWait(dt: number) {
    this.waitT -= dt;
    this.showPanel('WAITING FOR THE GATE', (1 - Math.max(0, this.waitT) / GATE_WAIT) * 100, null);
    if (this.waitT <= 0 && this.slidePath) this.beginClimb(this.slidePath);
  }

  private updateClimb(dt: number) {
    this.climbT += dt / 1.4;
    const path = this.slidePath!;
    const top = path.pts[0];
    const pos = this.climbFrom.clone().lerp(top, Math.min(1, this.climbT));
    this.game.player.position.set(pos.x, pos.y, pos.z);
    this.showPanel('CLIMBING THE LADDER', this.climbT * 100, null);
    if (this.climbT >= 1) {
      this.showPanel('TOP OF THE SLIDE', 100, null);
      (this.game as any).interact?.offer({
        id: 'waterpark-top', x: top.x, y: top.y, z: top.z, r: 3, priority: 3,
        label: this.gateOpen ? 'Ride down - gate open' : 'Ride down - gate shut, will not count',
        act: () => this.startSlide(),
      });
      if (this.game.input.pressed('KeyE')) this.startSlide();
    }
    if (this.game.input.pressed('KeyQ')) { this.mode = 'none'; this.game.player.frozen = false; this.game.player.teleport(new THREE.Vector3(this.X(-3.4), FY, this.Z(3.2))); this.hidePanel(); }
  }

  private updateSlide(dt: number) {
    const path = this.slidePath!;
    this.slideS += (7 + (this.game.input.down('KeyW') ? 3 : 0)) * dt;
    if (this.game.input.down('KeyA')) this.bank -= dt * 1.4;
    if (this.game.input.down('KeyD')) this.bank += dt * 1.4;
    this.bank = Math.max(-1.2, Math.min(1.2, this.bank));
    const tmp = new THREE.Vector3(); const yaw = [0];
    this.sample(path, this.slideS, tmp, yaw);
    const px = Math.cos(yaw[0] + Math.PI / 2), pz = -Math.sin(yaw[0] + Math.PI / 2);
    const pos = new THREE.Vector3(tmp.x + px * this.bank * 0.45, Math.max(FY + 0.4, tmp.y + 0.25), tmp.z + pz * this.bank * 0.45);
    this.game.player.position.set(pos.x, pos.y, pos.z);
    this.game.player.facing = yaw[0];
    this.game.shake = Math.max(this.game.shake ?? 0, Math.min(0.25, this.slideS / path.len * 0.25));
    this.showPanel('SLIDE!', (this.slideS / path.len) * 100, (this.bank * 50 + 50));
    if (this.slideS >= path.len) this.endSlide(Math.abs(this.bank) < 0.5);
    else if (this.game.input.pressed('KeyE')) this.endSlide(false);
  }

  private startWave() {
    this.mode = 'wave'; this.waveT = 0; this.waveUp = 0; this.waveBal = 0; this.wavePaid = false;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(this.wavePos.x, POOL_Y, this.wavePos.z));
    this.showPanel('WAVE POOL BALANCE', 0, null);
    this.game.bus.emit('toast', { big: 'WAVE POOL', small: 'A/D to fight the 3 s waves - stay up 20 s for 50 dollars' });
  }

  private endWave(fell: boolean) {
    this.mode = 'none';
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(this.X(-2.4), FY, this.Z(4.6)));
    this.hidePanel();
    this.game.bus.emit('toast', { big: fell ? 'WIPED OUT!' : 'WAVE OVER', small: fell ? 'The wave got you' : `You rode ${Math.floor(this.waveUp)} s up` });
  }

  private updateWave(dt: number) {
    this.waveT += dt;
    if (this.game.input.pressed('KeyA')) this.waveBal -= 0.55;
    if (this.game.input.pressed('KeyD')) this.waveBal += 0.55;
    this.waveBal += Math.sin(this.game.time * (Math.PI * 2) / 3 + 1.3) * 1.5 * dt;
    this.waveBal *= Math.exp(-dt * 0.4);
    const waveY = POOL_Y + Math.sin(this.game.time * (Math.PI * 2) / 3) * 0.22;
    this.game.player.position.set(this.wavePos.x + this.waveBal * 0.8, waveY, this.wavePos.z);
    this.game.player.facing = Math.PI / 2;
    if (Math.abs(this.waveBal) < 0.8) this.waveUp += dt;
    if (this.waveUp >= WAVE_GOAL && !this.wavePaid) {
      this.wavePaid = true;
      this.game.bus.emit('cash', { amount: WAVE_PAY, reason: 'aquarius wave pool' });
      this.game.bus.emit('toast', { big: '20 SECONDS UP!', small: `+${WAVE_PAY} dollars - the wave respects you` });
    }
    this.showPanel(`WAVE POOL - ${this.waveUp.toFixed(0)}/${WAVE_GOAL} s UP`, (this.waveUp / WAVE_GOAL) * 100, this.waveBal * 50 + 50);
    if (Math.abs(this.waveBal) > 1.2) this.endWave(true);
    else if (this.waveT >= WAVE_TIME) this.endWave(false);
    else if (this.game.input.pressed('KeyE')) this.endWave(false);
  }

  private buyPassOrRide(path: Path) {
    if (this.ridesLeft <= 0) {
      if (!charge(this.game, SLIDE_FEE, 'aquarius slide pass')) { this.game.bus.emit('toast', { big: 'SLIDE PASS', small: `A pass is ${SLIDE_FEE} dollars` }); return; }
      this.ridesLeft = 4;
    }
    this.startClimb(path);
  }

  private buySnack() {
    if (this.snackCd > 0) { this.game.bus.emit('toast', { big: 'SNACK COUNTER', small: 'The ice cream is still melting - wait a moment' }); return; }
    if (!charge(this.game, SNACK_PRICE, 'aquarius ice cream')) { this.game.bus.emit('toast', { big: 'SNACK COUNTER', small: `Ice cream is ${SNACK_PRICE} dollars` }); return; }
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
    this.snackCd = 30;
    this.game.bus.emit('toast', { big: 'ICE CREAM', small: '+20 HP - strawberry, obviously' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room?.group.visible ?? false;
    const dCenter = Math.hypot(p.x - CX, p.z - CZ);
    // The gate animates from the cycle clock wherever the room is drawn.
    const openness = dCenter < NEAR ? this.gatePhase() : this.gateOpen ? 1 : 0;
    this.gateOpen = openness > 0.5;
    if (this.gate) this.gate.position.y = POOL_Y + 0.35 + openness * 1.5;
    this.gateMat.emissiveIntensity = this.open() ? (this.gateOpen ? 1.7 + Math.sin(this.game.time * 6) * 0.4 : 0.4) : 0.15;
    if (dCenter < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2ae8ff' });
    this.snackCd = Math.max(0, this.snackCd - dt);
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode !== 'none') {
      if (dCenter > NEAR || !this.open() || this.game.player.vehicle) {
        this.mode = 'none'; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); this.hidePanel();
        this.game.bus.emit('toast', { big: 'RIDE STOPPED', small: 'You left the waterpark' });
        return;
      }
      if (this.mode === 'wait') this.updateWait(dt);
      else if (this.mode === 'climb') this.updateClimb(dt);
      else if (this.mode === 'slide') this.updateSlide(dt);
      else this.updateWave(dt);
      return;
    }
    if (dCenter > NEAR || this.game.player.vehicle) { this.setHud(''); return; }
    if (!this.open()) {
      this.setHud(dCenter < 60 ? 'AQUARIUS WATERPARK - CLOSED (10:00-22:00)' : '');
      return;
    }
    const nearStraight = this.dist(this.entryStraight.x, this.entryStraight.z) < 2.4;
    const nearSpiral = this.dist(this.entrySpiral.x, this.entrySpiral.z) < 2.4;
    const nearWave = this.dist(this.wavePos.x, this.wavePos.z) < 2.6;
    const nearSnack = this.dist(this.snackPos.x, this.snackPos.z) < 2.4;
    if (nearStraight || nearSpiral) {
      const path = nearStraight ? this.straight : this.spiral;
      this.setHud(this.gateOpen ? `GATE OPEN - ${this.gateRides}/4 gate rides` : 'GATE SHUT - a ride costs 10 s');
      (this.game as any).interact?.offer({
        id: 'waterpark-slide', x: nearStraight ? this.entryStraight.x : this.entrySpiral.x, y: 1, z: nearStraight ? this.entryStraight.z : this.entrySpiral.z, r: 2.4, priority: 3,
        label: this.ridesLeft ? `Ride the ${nearStraight ? 'straight' : 'spiral'} slide (${this.ridesLeft} left)` : `Slide pass - ${SLIDE_FEE} dollars, 4 rides`,
        act: () => this.buyPassOrRide(path),
      });
    } else if (nearWave) {
      this.setHud(this.gateOpen ? 'GATE OPEN - wave pool running' : 'GATE SHUT - wave pool resting');
      (this.game as any).interact?.offer({
        id: 'waterpark-wave', x: this.wavePos.x, y: 1, z: this.wavePos.z, r: 2.6, priority: 3,
        label: `Wave pool balance - 20 s up pays ${WAVE_PAY}`,
        act: () => this.startWave(),
      });
    } else if (nearSnack) {
      this.setHud('');
      (this.game as any).interact?.offer({
        id: 'waterpark-snack', x: this.snackPos.x, y: 1, z: this.snackPos.z, r: 2.4, priority: 3,
        label: `Ice cream - ${SNACK_PRICE} dollars, +20 HP`,
        act: () => this.buySnack(),
      });
    } else this.setHud('');
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.mode = 'none'; this.game.player.frozen = false;
    this.setHud(''); this.hidePanel(); this.panel.remove();
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    try { dropInteriors((r) => r.id === 'waterpark'); } catch { /* no registry */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    try { this.rings?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.root);
    this.gateMat?.dispose(); this.signMat?.dispose(); this.waveMat?.dispose();
    if (this.splash) { this.splash.geometry.dispose(); (this.splash.material as THREE.Material).dispose(); }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).waterpark;
  }
}
