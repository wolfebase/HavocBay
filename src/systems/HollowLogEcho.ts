// clearing: 24
/**
 * S2603/S3479 - Hollow Log Echo: a huge hollow log on trestles by the country
 * road. The echo is the log: knock the small logs (low pitch = gold deep
 * below) and dig 4 gold in 4 minutes for PAY.job (clean: PAY.score).
 * NEW: the Mouth Shout - shout into the hero log's cut mouth (facing the
 * road) twice and the final pay doubles; shouting at the hill elsewhere
 * costs 10 s. Entry PAY.petty, open 09:00-17:00, ground y 83.6 at (60,-2030).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 60, CZ = -2030, GY = 83.6, NEAR = 300, RUN_TIME = 240;
const STALL_X = 12, STALL_Z = 10;
const MOUTH_Z = -4.5; // local: hero log mouth faces -z, towards the road / show camera
const GOLD_DEPTH = 3;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface LogState { x: number; z: number; rot: number; depth: number; knocked: boolean; dug: boolean; gold: boolean }

const LOG_SPOTS: { x: number; z: number; rot: number }[] = [
  { x: -11, z: -6, rot: 0.2 }, { x: -6, z: 5, rot: -0.25 }, { x: -1, z: -6, rot: 0.35 },
  { x: 4, z: 5, rot: -0.15 }, { x: 9, z: -6, rot: 0.25 }, { x: 13, z: 5, rot: 0.1 },
];
const DEPTH_POOL = [5, 4, 3, 3, 1, 0]; // 4 gold (depth >= 3), 2 barren

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number) {
  parts.push(tint(geo.toNonIndexed(), hex));
}

function logGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.45, 0.45, 3.2, 12, 1, false); body.rotateZ(Math.PI / 2);
  part(parts, body, 0x7a5a34);
  const inner = new THREE.CylinderGeometry(0.34, 0.34, 3.1, 12, 1, true); inner.rotateZ(Math.PI / 2);
  part(parts, inner, 0x241608);
  const endA = new THREE.CircleGeometry(0.44, 12); endA.rotateY(Math.PI / 2); endA.translate(1.61, 0, 0);
  part(parts, endA, 0x3a2410);
  const endB = new THREE.CircleGeometry(0.44, 12); endB.rotateY(-Math.PI / 2); endB.translate(-1.61, 0, 0);
  part(parts, endB, 0x3a2410);
  for (const z of [-0.16, 0, 0.16]) {
    const ridge = new THREE.BoxGeometry(3.0, 0.07, 0.16); ridge.translate(0, 0.44, z);
    part(parts, ridge, 0x5d4023);
  }
  const moss = new THREE.BoxGeometry(1.4, 0.06, 0.5); moss.translate(-0.6, 0.46, 0.05);
  part(parts, moss, 0x3f6b2e);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

/** Hero log + trestles + listening post, one vertex-coloured mesh. Mouth at z = -4.5. */
function heroGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const LOG_Y = 1.35;
  const outer = new THREE.CylinderGeometry(1.05, 1.05, 9, 16, 1, true); outer.rotateX(Math.PI / 2); outer.translate(0, LOG_Y, 0);
  part(parts, outer, 0x7a5a34);
  const inner = new THREE.CylinderGeometry(0.82, 0.82, 8.7, 14, 1, true); inner.rotateX(Math.PI / 2); inner.scale(-1, 1, 1); inner.translate(0, LOG_Y, 0);
  part(parts, inner, 0x1c1208);
  const mouthRing = new THREE.TorusGeometry(0.93, 0.15, 8, 20); mouthRing.translate(0, LOG_Y, MOUTH_Z);
  part(parts, mouthRing, 0xc99a5a);
  const backRing = new THREE.TorusGeometry(0.93, 0.15, 8, 20); backRing.translate(0, LOG_Y, 4.5);
  part(parts, backRing, 0x8a6536);
  const backDisc = new THREE.CircleGeometry(0.82, 14); backDisc.rotateY(Math.PI); backDisc.translate(0, LOG_Y, -4.4);
  part(parts, backDisc, 0x160c04);
  for (const z of [-2, 2]) {
    const trim = new THREE.TorusGeometry(1.07, 0.05, 6, 22); trim.translate(0, LOG_Y, z);
    part(parts, trim, 0xd4af37);
  }
  for (const z of [-0.55, 0, 0.55]) {
    const ridge = new THREE.BoxGeometry(0.18, 0.09, 8.6); ridge.translate(0, LOG_Y + 1.03, z);
    part(parts, ridge, 0x5d4023);
  }
  // Trestles: two stone-footed A-frames with a cross beam under the log.
  for (const z of [-2.8, 2.8]) {
    for (const side of [-1, 1]) {
      const leg = new THREE.BoxGeometry(0.3, 1.7, 0.3);
      leg.rotateX(side * 0.38); leg.translate(side * 0.42, 0.78, z);
      part(parts, leg, 0x6b4a28);
    }
    const beam = new THREE.BoxGeometry(1.5, 0.28, 0.34); beam.translate(0, 1.12, z);
    part(parts, beam, 0x4a3420);
    for (const side of [-1, 1]) {
      const foot = new THREE.BoxGeometry(0.9, 0.35, 0.9); foot.translate(side * 0.62, 0.17, z);
      part(parts, foot, 0x8f8d84);
    }
  }
  // Stone mouth platform and listening-post pole beside the mouth.
  const slab = new THREE.BoxGeometry(4.4, 0.3, 3.2); slab.translate(0, 0.15, MOUTH_Z - 1.1);
  part(parts, slab, 0x8f8d84);
  const pole = new THREE.BoxGeometry(0.22, 3.6, 0.22); pole.translate(2.7, 1.8, MOUTH_Z);
  part(parts, pole, 0x4a3420);
  const cross = new THREE.BoxGeometry(1.7, 0.16, 0.16); cross.translate(2.7, 3.55, MOUTH_Z);
  part(parts, cross, 0x6b4a28);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class HollowLogEcho implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private logs!: InstBatch;
  private digRing!: InstHandle;
  private mouthRing!: InstHandle;
  private bellPivot = new THREE.Group();
  private glowMat = mats.unique({ color: 0x332a12, emissive: 0xffc83c, emissiveIntensity: 1, roughness: 0.4, metalness: 0.6 });
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private logsState: LogState[] = LOG_SPOTS.map((s) => ({ ...s, depth: 0, knocked: false, dug: false, gold: false }));
  private gold = 0;
  private empties = 0;
  private timeLeft = RUN_TIME;
  private tickAcc = 0;
  private ringIdx = -1;
  private ringColor = 0;
  private mouthShouts = 0;
  private mouthCd = 0;
  private hillCd = 0;
  private bellSwing = 0;
  private flash = 0;
  private mouthRingT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).hollowLogEcho = this;
    this.group.name = 'hollow-log-echo';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    if (!inst.hasKind('hollow-log')) {
      const geo = logGeometry();
      inst.defineKind('hollow-log', geo ?? new THREE.CylinderGeometry(0.45, 0.45, 3.2, 12).rotateZ(Math.PI / 2), mats.std({ vertexColors: true, roughness: 0.9 }));
    }
    this.logs = inst.batch('hollow-log', LOG_SPOTS.length, { owner: this.group });
    this.refreshLogs();
    this.digRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 2.2, color: 0xffffff, owner: this.group, visible: false });
    this.mouthRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ + MOUTH_Z, scale: 3.2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'hollow-log-echo', name: 'HOLLOW LOG ECHO', glyph: 'H', bg: '#7a5a34',
        rows: () => [
          { t: 'Hollow Log Echo', s: this.running ? `Gold ${this.gold}/4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 09:00-17:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffd23f' },
          { t: 'Start knocking', s: `4 gold pays ${PAY.job} dollars, clean pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  private build() {
    const hero = heroGeometry();
    if (hero) {
      this.geos.push(hero);
      const mesh = new THREE.Mesh(hero, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Bell (swings) and listening lamp share the one unique emissive material.
    const bellParts: THREE.BufferGeometry[] = [];
    const dome = new THREE.SphereGeometry(0.32, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    dome.translate(0, -0.08, 0);
    const skirt = new THREE.CylinderGeometry(0.34, 0.38, 0.16, 12); skirt.translate(0, -0.28, 0);
    bellParts.push(dome.toNonIndexed(), skirt.toNonIndexed());
    const bellGeo = mergeGeometries(bellParts, false);
    bellParts.forEach((g) => g.dispose());
    if (bellGeo) {
      this.geos.push(bellGeo);
      const bell = new THREE.Mesh(bellGeo, this.glowMat);
      bell.castShadow = false;
      this.bellPivot.add(bell);
      this.bellPivot.position.set(2.7, 3.55, MOUTH_Z);
      this.group.add(this.bellPivot);
    }
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.position.set(1.9, 3.65, MOUTH_Z);
    this.group.add(lamp);

    const earth: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); earth.push(tint(g, hex));
    };
    box(0, -0.06, 0, 30, 0.12, 22, 0x8a6f4a);
    for (const s of LOG_SPOTS) box(s.x, 0.02, s.z, 3.8, 0.05, 1.5, 0x4a3420);
    for (let i = 0; i < 5; i++) box(-2 + i * 1.1, 0.06, 9, 1.0, 0.12, 2.4, 0x8a6a40);
    const geo = mergeGeometries(earth, false);
    earth.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Six PropKit props: stall, desk, sign, neon, lamp, floodlight.
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -0.4, text: 'HOLLOW\nLOG ECHO', color: 0xffd23f });
    props.add(this.group, 'desk', { x: 12, z: 12, rotY: Math.PI, text: 'LISTEN' });
    props.add(this.group, 'sign', { x: -12, z: 12, rotY: Math.PI, text: 'SHOUT\nINTO THE LOG', color: 0xffd23f });
    props.add(this.group, 'neon', { x: -2, y: 4.2, z: -9.5, text: 'ECHO', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -13, z: 10 });
    props.add(this.group, 'floodlight', { x: 13, z: -10, rotY: -0.6 });
  }

  private refreshLogs() {
    for (let i = 0; i < this.logsState.length; i++) {
      const l = this.logsState[i];
      _e.set(0, l.rot, 0); _q.setFromEuler(_e);
      _m.compose(_p.set(l.x, 0.45, l.z), _q, _s.set(1, 1, 1));
      this.logs.setMatrixAt(i, _m);
      this.logs.setColorAt(i, _c.setHex(l.dug ? (l.gold ? 0xffc83c : 0x6b6b6b) : l.knocked ? 0xffe9a8 : 0xffffff));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private knockedCount(): number { return this.logsState.reduce((a, l) => a + (l.knocked ? 1 : 0), 0); }
  private pitchWord(depth: number): string {
    return depth >= 4 ? 'LOW RING' : depth === 3 ? 'LOW RING' : depth === 2 ? 'MID RING' : depth === 1 ? 'BRIGHT RING' : 'VERY BRIGHT RING';
  }

  private playAt(url: string, rate: number, x: number, z: number, volume = 0.6) {
    (this.game as any).audio?.play(url, { volume, rate, position: new THREE.Vector3(x, GY + 1, z) });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('HOLLOW LOG ECHO CLOSED', 'Opens 09:00 - 17:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'hollow log echo entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    const depths = [...DEPTH_POOL];
    for (let i = depths.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = depths[i]; depths[i] = depths[j]; depths[j] = t; }
    this.logsState.forEach((l, i) => { l.depth = depths[i]; l.knocked = false; l.dug = false; l.gold = false; });
    this.running = true; this.gold = 0; this.empties = 0; this.timeLeft = RUN_TIME; this.tickAcc = 0; this.ringIdx = -1;
    this.mouthShouts = 0; this.mouthCd = 0; this.hillCd = 0;
    this.refreshLogs();
    this.game.bus.emit('mission', { kind: 'start', id: 'hollow-log-echo', text: 'Knock the logs - low pitch means gold below' });
    this.game.hud.toast('HOLLOW LOG ECHO', 'Shout into the big log mouth - twice doubles the pay');
    this.playAt('/assets/audio/kenney-interface-sounds/bong_001.ogg', 1, CX + STALL_X, CZ + STALL_Z, 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.digRing.setVisible(false); this.ringIdx = -1; this.mouthRing.setVisible(false);
    this.logsState.forEach((l) => { l.knocked = false; l.dug = false; l.gold = false; });
    this.refreshLogs();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'hollow-log-echo' });
  }

  private knock(i: number) {
    if (!this.running) return;
    const l = this.logsState[i]; if (!l || l.dug || l.knocked) return;
    l.knocked = true;
    const rate = 1.55 - l.depth * 0.19;
    this.playAt('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', rate, CX + l.x, CZ + l.z, 0.7);
    this.refreshLogs();
    this.game.hud.toast(`${this.pitchWord(l.depth)} - LOG ${i + 1}`, l.depth >= GOLD_DEPTH ? 'Deep ring - gold likely below, dig it' : 'Shallow ring - probably empty');
    this.setHud(`GOLD ${this.gold}/4 - log ${i + 1} ${this.pitchWord(l.depth)} - ${Math.ceil(this.timeLeft)}s left`);
  }

  private dig(i: number) {
    if (!this.running) return;
    const l = this.logsState[i]; if (!l || l.dug || !l.knocked) return;
    l.dug = true; l.gold = l.depth >= GOLD_DEPTH;
    if (l.gold) {
      this.gold++;
      this.playAt('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 1, CX + l.x, CZ + l.z, 0.6);
      this.game.hud.toast(`GOLD! ${this.gold}/4`, this.gold >= 4 ? 'Four gold digs - paid up' : 'Low pitch paid off - keep digging low rings');
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'hollow-log-echo', text: `Gold ${this.gold}/4` });
      this.refreshLogs();
      if (this.gold >= 4) this.finish();
    } else {
      this.empties++;
      const lost = takeUpTo(this.game, PAY.petty, 'hollow log empty dig');
      this.playAt('/assets/audio/kenney-impact-sounds/impactGeneric_light_002.ogg', 0.6, CX + l.x, CZ + l.z, 0.6);
      this.game.hud.toast('EMPTY DIG', `-${lost} dollars - that ring was too bright`);
      this.refreshLogs();
    }
    if (this.running) this.setHud(`GOLD ${this.gold}/4 - empties ${this.empties} - ${Math.ceil(this.timeLeft)}s left`);
  }

  private shoutMouth() {
    if (!this.running || this.mouthShouts >= 2) return;
    this.mouthShouts++; this.mouthCd = 3; this.bellSwing = 1; this.flash = 1; this.mouthRingT = 1.2;
    this.mouthRing.setVisible(true);
    const raining = (this.game as any).weather?.name === 'rain' || (this.game as any).weather?.name === 'storm';
    this.playAt('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7, CX, CZ + MOUTH_Z, 0.8);
    this.game.hud.toast(this.mouthShouts >= 2 ? 'THE LOG ANSWERED TWICE' : 'THE LOG ANSWERED', this.mouthShouts >= 2 ? 'Final pay doubles - dig 4 gold' : raining ? 'Rainy, but the hollow roars - one more doubles the pay' : 'Shout again into the mouth - twice doubles the pay');
    this.setHud(`GOLD ${this.gold}/4 - mouth shouts ${this.mouthShouts}/2 - ${Math.ceil(this.timeLeft)}s left`);
  }

  private shoutHill() {
    if (!this.running) return;
    this.hillCd = 4; this.bellSwing = Math.max(this.bellSwing, 0.4);
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.playAt('/assets/audio/kenney-interface-sounds/bong_001.ogg', 1.4, this.game.player.position.x, this.game.player.position.z, 0.5);
    this.game.hud.toast('LOST IN THE HILLS', '-10 s - shout into the log mouth instead');
    this.setHud(`GOLD ${this.gold}/4 - ${Math.ceil(this.timeLeft)}s left`);
  }

  private finish() {
    const perfect = this.empties === 0;
    const doubled = this.mouthShouts >= 2;
    const pay = (perfect ? PAY.score : PAY.job) * (doubled ? 2 : 1);
    this.running = false; this.setHud('');
    this.digRing.setVisible(false); this.ringIdx = -1; this.mouthRing.setVisible(false);
    this.game.bus.emit('cash', { amount: pay, reason: doubled ? 'hollow log echo, mouth shout x2' : perfect ? 'hollow log echo, clean 4 gold' : 'hollow log echo, 4 gold' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'hollow-log-echo' });
    this.game.hud.toast(doubled ? 'ECHO DOUBLED - 4/4 GOLD' : perfect ? 'CLEAN ECHO - 4/4 GOLD' : 'GOLD FOUND - 4/4', `+${pay} dollars`);
    this.logsState.forEach((l) => { l.knocked = false; l.dug = false; l.gold = false; });
    this.refreshLogs();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) {
      if (this.group.visible) this.group.visible = false;
      if (this.running) this.stop(); this.setHud('');
      return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // One moving thing: bell swing, lamp/bell pulse on the shared glow material.
    if (this.bellSwing > 0) {
      this.bellSwing = Math.max(0, this.bellSwing - d * 1.1);
      this.bellPivot.rotation.x = Math.sin(this.game.time * 18) * 0.35 * this.bellSwing;
    }
    this.flash = Math.max(0, this.flash - d * 1.4);
    const raining = (this.game as any).weather?.name === 'rain' || (this.game as any).weather?.name === 'storm';
    this.glowMat.emissiveIntensity = 0.7 + (raining ? 0.25 : 0.5) * Math.sin(this.game.time * (raining ? 1.1 : 2.2)) + this.flash * 2.2;
    if (this.mouthRingT > 0) { this.mouthRingT -= d; if (this.mouthRingT <= 0) this.mouthRing.setVisible(false); }
    const p = this.game.player.position;
    if (this.mouthCd > 0) this.mouthCd -= d;
    if (this.hillCd > 0) this.hillCd -= d;
    if (this.running) {
      this.tickAcc += d;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0; this.timeLeft -= 1;
        if (this.timeLeft <= 0) {
          this.game.bus.emit('mission', { kind: 'fail', id: 'hollow-log-echo', text: 'Time ran out' });
          this.game.hud.toast('TIME UP', `${this.gold}/4 gold - the low rings wait for tomorrow`);
          this.stop(); return;
        }
        this.setHud(`GOLD ${this.gold}/4 - mouth ${this.mouthShouts}/2 - ${Math.ceil(this.timeLeft)}s left`);
      }
      const mouthD = (p.x - CX) ** 2 + (p.z - (CZ + MOUTH_Z)) ** 2;
      const centreD = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
      if (!this.game.player.vehicle && !this.game.dead) {
        if (mouthD < 12.25 && this.mouthShouts < 2 && this.mouthCd <= 0) {
          (this.game as any).interact?.offer({
            id: 'hollow-log-mouth', x: CX, y: GY + 1.3, z: CZ + MOUTH_Z, r: 3.5, priority: 6, hold: 0.6,
            label: `Shout into the mouth - ${this.mouthShouts}/2, doubles the pay`,
            act: () => this.shoutMouth(),
          });
        } else if (centreD < 225 && mouthD >= 12.25 && this.hillCd <= 0) {
          (this.game as any).interact?.offer({
            id: 'hollow-log-hill', x: p.x, y: GY + 1, z: p.z, r: 15, priority: 4, hold: 0.6,
            label: 'Shout at the hill - costs 10 s',
            act: () => this.shoutHill(),
          });
        }
      }
      let best = -1, bestD = Infinity;
      for (let i = 0; i < this.logsState.length; i++) {
        const dd = (p.x - (CX + this.logsState[i].x)) ** 2 + (p.z - (CZ + this.logsState[i].z)) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const l = this.logsState[best];
        const col = l.dug ? 0x888888 : l.knocked ? 0xffd23f : 0xffffff;
        if (best !== this.ringIdx || col !== this.ringColor) {
          this.ringIdx = best; this.ringColor = col;
          this.digRing.set(CX + l.x, GY + 0.06, CZ + l.z, 2.2); this.digRing.setColor(col); this.digRing.setVisible(true);
        }
        if (!this.game.player.vehicle && !this.game.dead && bestD < 12.25) {
          if (!l.knocked && !l.dug) {
            (this.game as any).interact?.offer({
              id: 'hollow-log-knock', x: CX + l.x, y: GY + 1, z: CZ + l.z, r: 3.5, priority: 5, hold: 0.8,
              label: `Knock log ${best + 1} - listen for the pitch`,
              act: () => this.knock(best),
            });
          } else if (l.knocked && !l.dug) {
            (this.game as any).interact?.offer({
              id: 'hollow-log-dig', x: CX + l.x, y: GY + 1, z: CZ + l.z, r: 3.5, priority: 5, hold: 1.2,
              label: `Dig log ${best + 1} - ${this.pitchWord(l.depth)}`,
              act: () => this.dig(best),
            });
          }
        }
      }
    } else {
      this.setHud('');
      const sd = (p.x - (CX + STALL_X)) ** 2 + (p.z - (CZ + STALL_Z)) ** 2;
      if (this.open() && !this.game.player.vehicle && !this.game.dead && sd < 36) {
        (this.game as any).interact?.offer({
          id: 'hollow-log-entry', x: CX + STALL_X, y: GY + 1, z: CZ + STALL_Z, r: 6, priority: 3, hold: 0.5,
          label: `Hollow Log Echo - entry ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, gold: this.gold, empties: this.empties, knocked: this.knockedCount(), open: this.open(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)), mouthShouts: this.mouthShouts };
  }

  dispose() {
    this.disposed = true; this.running = false; this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose();
    try { this.logs.dispose(); this.digRing.remove(); this.mouthRing.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).hollowLogEcho;
  }
}
