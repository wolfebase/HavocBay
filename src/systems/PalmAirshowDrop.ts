/**
 * S2837 North Palm Airshow - catch the drop while the plane banks.
 * The fun is: the plane is the target - it banks left and right over the
 * Palm Flats south edge and drops beach balls as it passes, so you catch
 * under a moving sky, not a fixed ring. One offer starts a 3-minute
 * flypast for PAY.petty: 6 passes, one ball per pass, hold 1 s under a
 * falling ball to catch it for PAY.petty, six catches pay PAY.job, a
 * missed ball costs 10 s. Plane flies high above the roads; all play
 * stays on the open ground at (451, -540).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 451, CZ = -540;
const NEAR = 300;
const RUN_S = 180;
const PASSES = 6;
const PLANE_Y = 22;
const PLANE_SPEED = 27;
const TURN_S = 1.4;
const BALL_G = 12;
const CATCH_R = 5;

const DX = [-7, -3.5, 0, 3.5, 7, 0]; // drop x offset per pass
const DZ = [-9, -4.5, 0, 4.5, 9, 0]; // drop z offset per pass

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const out = tint(g.toNonIndexed(), hex);
  out.rotateX(rx); out.rotateY(ry); out.rotateZ(rz); out.translate(x, y, z);
  return out;
}

interface Ball { x: number; y: number; z: number; vy: number; state: 'idle' | 'falling' | 'done' }

const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const BALL_COLS = [0xff3344, 0xffd23f, 0x35e0ff, 0x3cdc5a, 0xff8a2a, 0xb070ff];

export class PalmAirshowDrop implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private plane = new THREE.Group();
  private planeGeo: THREE.BufferGeometry | null = null;
  private standingGeo: THREE.BufferGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private signGeo: THREE.BufferGeometry | null = null;
  private frameGeo: THREE.BufferGeometry | null = null;
  private vcMat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
  private glowMat = mats.basic({ vertexColors: true });
  private signMat = mats.unique({ color: 0x14161c, emissive: 0xff3344, emissiveIntensity: 0.9, roughness: 0.6 });
  private spareMat = mats.basic({ color: 0xffd23f });
  private groupShown = true;
  private planeShown = true;
  private ballsShown = true;
  private pedShown = false;
  private homeShown = true;
  private catchShown = false;
  private lastPlaneX = 0; private lastPlaneY = 0; private lastPlaneZ = 0;
  private lastPlaneYaw = 0; private lastPlaneBank = 0;
  private ballShown: boolean[] = [];
  private ballLast = new Float32Array(PASSES * 3);
  private balls!: InstBatch;
  private catchRing: ReturnType<typeof inst.add> | null = null;
  private homeRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = RUN_S;
  private catches = 0;
  private misses = 0;
  private pass = 0; // next pass to fly
  private phase: 'fly' | 'turn' = 'turn';
  private phaseT = 0;
  private px = CX; private pz = CZ - 75; private prevPz = CZ - 75;
  private dir = 1;
  private dropped = false;
  private checkT = 0;
  private catchable = -1; // ball index eligible for the catch offer, -1 none (10 Hz)
  private ballsArr: Ball[] = [];
  private ped: CharacterModel | null = null;
  private onDeath = () => { if (!this.disposed && this.active) this.end(false); };

  constructor(private game: Game) {
    (game as any).palmAirshowDrop = this;
    this.group.name = 'palm-airshow-drop';
    this.game.gfx.scene.add(this.group);
    this.buildPlane();
    this.buildProps();
    this.buildBalls();
    this.makePed();
    this.setPlaneVisible(false);
    this.group.add(this.plane);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'palm-airshow', name: 'AIRSHOW', glyph: 'A', bg: '#c0392b',
        rows: () => [
          { t: this.active ? `Flypast live - ${Math.ceil(this.timeLeft)}s left` : 'North Palm Airshow', s: this.active ? `Catches: ${this.catches}/${PASSES}` : `6 passes - each ball ${PAY.petty} dollars, all six ${PAY.job}`, c: '#ff8a8a' },
          { t: this.active ? 'Catch the falling ball' : 'Start a flypast', s: this.active ? 'Hold the prompt under a falling ball' : `${PAY.petty} dollars entry, 3 minutes`, act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.busy(),
      catches: this.catches, misses: this.misses, pass: this.pass, timeLeft: Math.round(this.timeLeft),
      planeVisible: this.plane.visible, planeY: Math.round(this.plane.position.y),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** One merged mesh: fuselage, nose, wings, tail, cockpit, prop disc. Local space, nose +z. */
  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.55, 0.62, 8.4, 12), 0xd8322a, 0, 0, 0, Math.PI / 2), // fuselage
      part(new THREE.ConeGeometry(0.55, 1.6, 12), 0xff5a4a, 0, 0, 5.0, Math.PI / 2), // nose
      part(new THREE.BoxGeometry(11.5, 0.16, 1.5), 0xf2f0ea, 0, 0.15, 1.2), // main wing
      part(new THREE.BoxGeometry(1.6, 0.14, 1.1), 0xffd23f, -5.9, 0.15, 1.2), // wing tip L
      part(new THREE.BoxGeometry(1.6, 0.14, 1.1), 0xffd23f, 5.9, 0.15, 1.2), // wing tip R
      part(new THREE.BoxGeometry(3.6, 0.14, 1.0), 0x2a6fd8, 0, 0.35, -3.9), // tailplane
      part(new THREE.BoxGeometry(0.14, 1.3, 1.0), 0x2a6fd8, 0, 0.65, -3.9), // fin
      part(new THREE.BoxGeometry(1.0, 0.55, 1.4), 0x9fd8ff, 0, 0.6, 1.5), // cockpit canopy
      part(new THREE.CylinderGeometry(0.85, 0.85, 0.12, 16), 0x3a4048, 0, 0, 6.0, Math.PI / 2), // prop disc
      part(new THREE.BoxGeometry(0.22, 1.9, 0.08), 0x20262c, 0, 0, 6.1), // prop blade
      part(new THREE.SphereGeometry(0.28, 10, 8), 0xffd23f, 0, 0, 5.9), // spinner
      part(new THREE.BoxGeometry(0.3, 0.5, 0.3), 0x8a8f96, 0, -0.7, -1.2), // belly keel
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.planeGeo = geo;
    const mesh = new THREE.Mesh(geo, this.vcMat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.userData.hero = true;
    this.plane.add(mesh);
  }

  private setGroupVisible(v: boolean) { if (this.groupShown === v) return; this.groupShown = v; this.group.visible = v; }
  private setPlaneVisible(v: boolean) { if (this.planeShown === v) return; this.planeShown = v; this.plane.visible = v; }
  private setBallsVisible(v: boolean) { if (this.ballsShown === v) return; this.ballsShown = v; this.balls.visible = v; }
  private setPedVisible(v: boolean) { if (this.pedShown === v || !this.ped) return; this.pedShown = v; this.ped.object.visible = v; }
  private setHomeVisible(v: boolean) { if (this.homeShown === v || !this.homeRing) return; this.homeShown = v; this.homeRing.setVisible(v); }
  private setCatchVisible(v: boolean) { if (this.catchShown === v || !this.catchRing) return; this.catchShown = v; this.catchRing.setVisible(v); }
  private setBall(i: number, x: number, y: number, z: number) {
    const k = i * 3;
    if (this.ballShown[i] && this.ballLast[k] === x && this.ballLast[k + 1] === y && this.ballLast[k + 2] === z) return;
    _m.makeTranslation(x, y, z); this.balls.setMatrixAt(i, _m);
    this.ballShown[i] = true; this.ballLast[k] = x; this.ballLast[k + 1] = y; this.ballLast[k + 2] = z;
  }
  private hideBall(i: number) {
    if (!this.ballShown[i]) return;
    _m.makeScale(0, 0, 0); this.balls.setMatrixAt(i, _m); this.ballShown[i] = false;
  }

  /** One merged standing mesh (vertex colours), one merged glow mesh, one sign board + frame. */
  private buildProps() {
    const s: THREE.BufferGeometry[] = [];
    const g: THREE.BufferGeometry[] = [];
    const FZ = CZ + 10, RZ = CZ - 3;
    for (const sx of [-8, 8]) {
      s.push(part(new THREE.BoxGeometry(0.35, 4.6, 0.35), 0x2e3136, CX + sx, 2.3, FZ));
      s.push(part(new THREE.BoxGeometry(1.2, 0.3, 1.2), 0x8c9096, CX + sx, 0.15, FZ));
      s.push(part(new THREE.BoxGeometry(0.18, 0.18, 0.18), 0xd8322a, CX + sx, 3.4, FZ));
      g.push(part(new THREE.SphereGeometry(0.18, 10, 8), 0xff3344, CX + sx, 4.0, FZ + 0.1));
    }
    for (const sx of [-4.2, 4.2]) {
      s.push(part(new THREE.BoxGeometry(0.3, 6.7, 0.3), 0x2e3136, CX + sx, 3.35, FZ));
      s.push(part(new THREE.BoxGeometry(1.0, 0.3, 1.0), 0x8c9096, CX + sx, 0.15, FZ));
    }
    s.push(part(new THREE.BoxGeometry(16.8, 0.4, 0.4), 0x2e3136, CX, 4.4, FZ));
    s.push(part(new THREE.BoxGeometry(17.2, 0.18, 0.5), 0xd8322a, CX, 4.68, FZ));
    s.push(part(new THREE.BoxGeometry(16.8, 0.25, 0.25), 0x8c9096, CX, 1.0, FZ));
    s.push(part(new THREE.BoxGeometry(0.25, 4.2, 0.25), 0x8c9096, CX - 6, 2.2, FZ, 0, 0, 0.6));
    s.push(part(new THREE.BoxGeometry(0.25, 4.2, 0.25), 0x8c9096, CX + 6, 2.2, FZ, 0, 0, -0.6));
    g.push(part(new THREE.BoxGeometry(16.0, 0.12, 0.12), 0xff3344, CX, 4.15, FZ + 0.18));
    for (const sx of [-3, 3]) {
      s.push(part(new THREE.BoxGeometry(0.3, 3.4, 0.3), 0x2a6fd8, CX + sx, 1.7, RZ));
      s.push(part(new THREE.BoxGeometry(1.0, 0.25, 1.0), 0x8c9096, CX + sx, 0.13, RZ));
    }
    s.push(part(new THREE.BoxGeometry(6.6, 0.3, 0.3), 0x2a6fd8, CX, 3.4, RZ));
    s.push(part(new THREE.BoxGeometry(6.5, 0.22, 0.22), 0x8c9096, CX, 1.7, RZ, 0, 0, 0.85));
    s.push(part(new THREE.BoxGeometry(0.12, 1.2, 0.12), 0x20262c, CX, 2.7, RZ));
    s.push(part(new THREE.CylinderGeometry(2.2, 2.2, 0.12, 24), 0x8a2a22, CX, 0.06, CZ));
    g.push(part(new THREE.SphereGeometry(0.22, 10, 8), 0xffd23f, CX, 3.2, RZ));
    s.push(part(new THREE.BoxGeometry(24, 0.22, 0.5), 0x9a9a96, CX, 0.11, CZ + 13));
    s.push(part(new THREE.BoxGeometry(0.5, 0.22, 20), 0x9a9a96, CX - 14, 0.11, CZ));
    s.push(part(new THREE.BoxGeometry(0.5, 0.22, 20), 0x9a9a96, CX + 14, 0.11, CZ));
    g.push(part(new THREE.BoxGeometry(24, 0.08, 0.3), 0xffd23f, CX, 0.18, CZ + 13.15));
    for (const [dx, dz] of [[-10, 12], [-6, 12], [6, 12], [10, 12], [-7, -12], [7, -12]] as const) {
      s.push(part(new THREE.ConeGeometry(0.35, 0.9, 12), 0xff8a2a, CX + dx, 0.45, CZ + dz));
      s.push(part(new THREE.CylinderGeometry(0.24, 0.24, 0.18, 12), 0xf2f0ea, CX + dx, 0.45, CZ + dz));
      s.push(part(new THREE.BoxGeometry(0.6, 0.08, 0.6), 0x20262c, CX + dx, 0.04, CZ + dz));
    }
    s.push(part(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 14), 0xd8322a, CX - 13, 0.5, CZ + 8));
    s.push(part(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 14), 0x2a6fd8, CX + 13, 0.5, CZ + 8));
    s.push(part(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 14), 0xffd23f, CX + 12, 0.5, CZ - 9));
    s.push(part(new THREE.BoxGeometry(1.1, 1.1, 1.1), 0x6b4a2e, CX - 13.5, 0.55, CZ + 4));
    s.push(part(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0x8a5a3a, CX - 13.5, 1.5, CZ + 4));
    s.push(part(new THREE.BoxGeometry(1.1, 1.1, 1.1), 0x6b4a2e, CX + 13, 0.55, CZ - 4));
    for (const sx of [-12, 12]) {
      s.push(part(new THREE.CylinderGeometry(0.09, 0.11, 3.4, 8), 0x2e3136, CX + sx, 1.7, CZ + 9));
      s.push(part(new THREE.BoxGeometry(0.5, 0.18, 0.5), 0x20262c, CX + sx, 3.45, CZ + 9));
      g.push(part(new THREE.BoxGeometry(0.42, 0.12, 0.42), 0xffe0a0, CX + sx, 3.55, CZ + 9));
    }
    for (const sx of [-11.5, 11.5]) {
      s.push(part(new THREE.BoxGeometry(4, 0.25, 0.25), 0xffd23f, CX + sx, 0.9, CZ + 6));
      s.push(part(new THREE.BoxGeometry(0.18, 0.9, 0.18), 0x2e3136, CX + sx - 1.9, 0.45, CZ + 6));
      s.push(part(new THREE.BoxGeometry(0.18, 0.9, 0.18), 0x2e3136, CX + sx + 1.9, 0.45, CZ + 6));
    }
    const letters: Record<string, [number, number, number, number][]> = {
      A: [[-0.3, 0, 0.16, 0.9], [0.3, 0, 0.16, 0.9], [-0.3, 0.3, 0.76, 0.16], [0, -0.34, 0.16, 0.28]],
      I: [[0, 0, 0.16, 0.9], [0, 0.38, 0.7, 0.16], [0, -0.38, 0.7, 0.16]],
      R: [[-0.3, 0, 0.16, 0.9], [-0.3, 0.32, 0.6, 0.16], [0.3, 0.32, 0.16, 0.4], [-0.3, 0.05, 0.6, 0.16], [0.08, -0.1, 0.45, 0.16], [0.3, -0.2, 0.16, 0.4]],
      S: [[0, 0.38, 0.7, 0.16], [-0.3, 0.22, 0.16, 0.4], [-0.3, 0.05, 0.6, 0.16], [0.3, -0.22, 0.16, 0.4], [0, -0.38, 0.7, 0.16]],
      H: [[-0.3, 0, 0.16, 0.9], [0.3, 0, 0.16, 0.9], [0, 0, 0.6, 0.16]],
      O: [[-0.3, 0, 0.16, 0.9], [0.3, 0, 0.16, 0.9], [0, 0.38, 0.76, 0.16], [0, -0.38, 0.76, 0.16]],
      W: [[-0.35, 0, 0.16, 0.9], [0, -0.12, 0.16, 0.9], [0.35, 0, 0.16, 0.9], [-0.15, -0.35, 0.3, 0.16], [0.15, -0.35, 0.3, 0.16]],
    };
    const word = 'AIRSHOW';
    for (let li = 0; li < word.length; li++) {
      const col = li % 2 === 0 ? 0xff3344 : 0xffd23f;
      for (const [dx, dy, w, h] of letters[word[li]]) {
        g.push(part(new THREE.BoxGeometry(w, h, 0.1), col, CX - 3.3 + li * 1.15 + dx, 5.6 + dy, FZ + 0.14));
      }
    }
    const sGeo = mergeGeometries(s, false); s.forEach((geo) => geo.dispose());
    if (sGeo) { this.standingGeo = sGeo; const m = new THREE.Mesh(sGeo, this.vcMat); m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const gGeo = mergeGeometries(g, false); g.forEach((geo) => geo.dispose());
    if (gGeo) { this.glowGeo = gGeo; const m = new THREE.Mesh(gGeo, this.glowMat); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    this.frameGeo = new THREE.BoxGeometry(9.4, 2.1, 0.12);
    const frame = new THREE.Mesh(this.frameGeo, this.spareMat); frame.position.set(CX, 5.6, FZ - 0.06); frame.castShadow = false; this.group.add(frame);
    this.signGeo = new THREE.BoxGeometry(9, 1.7, 0.22);
    const sign = new THREE.Mesh(this.signGeo, this.signMat); sign.position.set(CX, 5.6, FZ); sign.castShadow = false; this.group.add(sign);
  }

  private buildBalls() {
    for (let i = 0; i < PASSES; i++) { this.ballsArr.push({ x: CX, y: 0, z: CZ, vy: 0, state: 'idle' }); this.ballShown[i] = false; }
    this.balls = inst.batch('sphere', PASSES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0xffffff });
    this.setBallsVisible(false);
    for (let i = 0; i < PASSES; i++) this.balls.setColorAt(i, _col.setHex(BALL_COLS[i % BALL_COLS.length]));
    this.homeRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff3344, owner: this.group });
    this.catchRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.setCatchVisible(false);
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.55));
      m.object.position.set(CX - 11.5, 0, CZ + 2.5);
      m.object.rotation.y = Math.PI / 2; // facing the catch ground
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.visible = false; // live only
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped optional */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'airshow flypast entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true;
    this.setBallsVisible(true);
    this.setPedVisible(true);
    this.timeLeft = RUN_S; this.catches = 0; this.misses = 0; this.pass = 0;
    this.phase = 'turn'; this.phaseT = 0.6; this.checkT = 0; this.catchable = -1;
    for (const b of this.ballsArr) { b.state = 'idle'; b.y = 0; b.vy = 0; }
    this.hideBalls();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-airshow-drop', text: 'North Palm Airshow - catch the dropped balls' });
    this.game.hud.toast('AIRSHOW FLYPAST!', `6 passes - each catch +${PAY.petty} dollars, all six +${PAY.job}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.end(false); }
  cancel() { this.end(false); }
  abort() { this.end(false); }

  private hideBalls() { for (let i = 0; i < PASSES; i++) this.hideBall(i); }

  private beginPass() {
    this.dir = this.pass % 2 === 0 ? 1 : -1;
    this.pz = CZ - this.dir * 75;
    this.prevPz = this.pz;
    this.px = CX + DX[this.pass];
    this.dropped = false;
    this.phase = 'fly';
    this.setPlaneVisible(true);
  }

  private dropBall() {
    const b = this.ballsArr[this.pass];
    b.x = this.px; b.z = this.pz; b.y = PLANE_Y - 1; b.vy = 0; b.state = 'falling';
    this.catchRing?.set(b.x, 0.05, b.z, 2.2);
    this.setCatchVisible(true);
    this.setBall(this.pass, b.x, b.y, b.z);
    this.game.hud.toast('BALL AWAY!', 'Hold under the falling ball to catch it');
  }

  private catchBall(i: number) {
    const b = this.ballsArr[i];
    if (b.state !== 'falling') return;
    b.state = 'done';
    this.hideBall(i);
    this.setCatchVisible(false);
    this.catches++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'airshow ball caught' });
    this.game.hud.toast(`BALL CAUGHT ${this.catches}/${PASSES}`, `+${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.4, position: new THREE.Vector3(b.x, 1, b.z) }); } catch { /* optional */ }
    if (this.catches >= PASSES) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all six airshow balls caught' });
      this.game.hud.toast('AIRSHOW PERFECT!', `All six caught - +${PAY.job} dollars bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-airshow-drop', text: 'All six balls caught' });
      this.end(true);
    }
  }

  private missBall(i: number) {
    const b = this.ballsArr[i];
    if (b.state !== 'falling') return;
    b.state = 'done';
    this.hideBall(i);
    this.setCatchVisible(false);
    this.misses++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('BALL MISSED', '10 s off the clock');
  }

  /** 10 Hz while live: who can the player catch, and has a ball hit the ground? */
  private checkDrop() {
    const p = this.game.player.position;
    this.catchable = -1;
    for (let i = 0; i < PASSES; i++) {
      const b = this.ballsArr[i];
      if (b.state !== 'falling') continue;
      if (b.y <= 0.5) { this.missBall(i); continue; }
      if (this.catchable < 0 && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < CATCH_R * CATCH_R) this.catchable = i;
    }
  }

  private end(done: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setPlaneVisible(false);
    this.setBallsVisible(false);
    this.setPedVisible(false);
    this.hideBalls();
    this.setCatchVisible(false);
    this.setHud('');
    if (!done) this.game.bus.emit('mission', { kind: 'fail', id: 'palm-airshow-drop', text: 'Flypast over' });
    else this.game.hud.toast('AIRSHOW DONE', `${this.catches} balls caught`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (this.disposed || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
      const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
      if (rp && Number.isFinite(rp.x) && Number.isFinite(rp.z) && (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 <= 60 * 60) this.setGroupVisible(true);
      else this.setGroupVisible(false);
      if (this.disposed) return;
      this.setHud('');
      return;
    }
    this.setGroupVisible(true);
    const d = Math.min(dt, 0.05);
    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120 && this.ped) { try { this.ped.update(d); } catch { /* clip loading */ } }
    if (!this.active) {
      this.setHomeVisible(true);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        this.setHud(`AIRSHOW - 6 passes, each ball ${PAY.petty} dollars, all six ${PAY.job}`);
        (this.game as any).interact?.offer({
          id: 'palm-airshow-start', x: CX, y: 1, z: CZ, r: 6, priority: 8, hold: 1.5,
          label: `Start airshow flypast - ${PAY.petty} dollars entry, 3 minutes`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false); return; }
    this.game.frameBlips.push(this.blip);
    // Plane flight: turns hidden, then a banked pass, drop on crossing the pass's drop z.
    if (this.phase === 'turn') {
      this.phaseT -= d;
      if (this.phaseT <= 0) {
        if (this.pass >= PASSES) { this.end(this.catches >= PASSES); return; }
        this.beginPass();
      }
    } else {
      this.prevPz = this.pz;
      this.pz += this.dir * PLANE_SPEED * d;
      const dropZ = CZ + DZ[this.pass];
      if (!this.dropped && ((this.dir > 0 && this.prevPz < dropZ && this.pz >= dropZ) || (this.dir < 0 && this.prevPz > dropZ && this.pz <= dropZ))) {
        this.dropped = true;
        this.dropBall();
      }
      const bank = this.dir > 0 ? -0.85 : 0.85;
      const yaw = this.dir > 0 ? 0 : Math.PI;
      if (this.lastPlaneX !== this.px || this.lastPlaneY !== PLANE_Y || this.lastPlaneZ !== this.pz) { this.lastPlaneX = this.px; this.lastPlaneY = PLANE_Y; this.lastPlaneZ = this.pz; this.plane.position.set(this.px, PLANE_Y, this.pz); }
      if (this.lastPlaneYaw !== yaw || this.lastPlaneBank !== bank) { this.lastPlaneYaw = yaw; this.lastPlaneBank = bank; this.plane.rotation.set(0, yaw, bank, 'YXZ'); }
      const endZ = CZ + this.dir * 75;
      if ((this.dir > 0 && this.pz >= endZ) || (this.dir < 0 && this.pz <= endZ)) {
        this.setPlaneVisible(false);
        this.pass++;
        this.phase = 'turn'; this.phaseT = TURN_S;
      }
    }
    // Falling balls: physics every frame, landing / catch eligibility at 10 Hz.
    for (let i = 0; i < PASSES; i++) {
      const b = this.ballsArr[i];
      if (b.state !== 'falling') continue;
      b.vy += BALL_G * d;
      b.y -= b.vy * d;
      if (b.y <= 0.45) b.y = 0.45;
      this.setBall(i, b.x, b.y, b.z);
    }
    this.checkT += d;
    if (this.checkT >= 0.1) { this.checkT -= 0.1; this.checkDrop(); }
    if (this.catchable >= 0 && !this.game.player.vehicle && !this.game.dead) {
      const b = this.ballsArr[this.catchable];
      (this.game as any).interact?.offer({
        id: 'palm-airshow-catch', x: b.x, y: 1, z: b.z, r: CATCH_R, priority: 10, hold: 1,
        label: `Hold to catch the ball - +${PAY.petty} dollars (${this.catches}/${PASSES})`,
        act: () => this.catchBall(this.catchable),
      });
    }
    this.setHud(`AIRSHOW ${this.catches}/${PASSES} caught - ${Math.ceil(this.timeLeft)}s left${this.phase === 'fly' && !this.dropped ? ' - plane incoming' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.end(false);
    this.game.gfx.scene.remove(this.group);
    this.balls.dispose();
    this.homeRing?.remove();
    this.catchRing?.remove();
    this.homeRing = null; this.catchRing = null;
    this.planeGeo?.dispose(); this.planeGeo = null;
    this.standingGeo?.dispose(); this.standingGeo = null;
    this.glowGeo?.dispose(); this.glowGeo = null;
    this.signGeo?.dispose(); this.signGeo = null;
    this.frameGeo?.dispose(); this.frameGeo = null;
    this.signMat.dispose();
    this.ped = null;
    this.hud?.remove();
    delete (this.game as any).palmAirshowDrop;
  }
}
