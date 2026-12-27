// clearing: 24
/**
 * S2520 Owl Answer - hoot, listen, follow the reply.
 * Hooting makes the owl at the next nest answer; the pitch of the
 * answer is the bearing from your facing: high = ahead, low = behind,
 * mid = to a side. Walk on foot to the answering nest and bank.
 * Entry PAY.petty, 4 minutes, 4 nests: each banks PAY.petty, all 4
 * pay PAY.job, all 4 with no wrong hoot pays PAY.score. A hoot in
 * the open (outside the 24 m clearing) costs PAY.petty and adds
 * 20 heat. Perf: 1 owl, 4 inst rings, skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = -118, CZ = -1122;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 19, CLOSE_H = 23;
const CLEAR_R = 24;
const NEST_R = 3.1;
const HOOT_COOL = 1.2;
const HOOT_FILE = '/assets/audio/kenney-digital-audio/pepSound2.ogg';
const ANSWER_FILE = '/assets/audio/kenney-digital-audio/lowDown.ogg';

const STALL: readonly [number, number] = [-118, -1118];
// Nests in a loose diamond around the stall, 14-21 m out.
const NESTS: readonly (readonly [number, number])[] = [
  [-102, -1132], [-134, -1134], [-106, -1108], [-130, -1106],
];
const RING_IDLE = 0x8a6a3a, RING_TARGET = 0xffd23f, RING_DONE = 0x3f8f4f;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = flat(geo);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}
function wrapAngle(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }
function pitchWord(rate: number): string {
  if (rate >= 1.35) return 'HIGH - AHEAD';
  if (rate >= 1.2) return 'HIGH - AHEAD-LEFT';
  if (rate >= 0.95) return 'MID - TO A SIDE';
  if (rate >= 0.8) return 'LOW - BEHIND-SIDE';
  return 'LOW - BEHIND';
}

export class OwlAnswer implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private rings!: InstBatch;
  private stallRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private baseY = 43.4;
  private owlHead: THREE.Group | null = null;
  private owlBody: THREE.Group | null = null;
  private owlT = 0;
  private owlBaseY = 0;
  private mergedGeo: THREE.BufferGeometry | null = null;

  private running = false;
  private timeLeft = DURATION;
  private order: number[] = [];
  private found = 0;
  private wrongHoots = 0;
  private hootCool = 0;
  private answerT = -1; // seconds left of the owl's head-turn / hint
  private lastRate = 0;

  constructor(private game: Game) {
    (game as any).owlAnswer = this;
    this.group.name = 'owl-answer';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', NESTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: RING_IDLE });
    for (let i = 0; i < NESTS.length; i++) {
      _m.makeTranslation(NESTS[i][0], this.yAt(NESTS[i][0], NESTS[i][1]) + 0.15, NESTS[i][1]);
      this.rings.setMatrixAt(i, _m);
    }
    this.stallRing = inst.add('ring', { x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 0.15, z: STALL[1], scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'owl', name: 'OWL ANSWER', glyph: 'O', bg: '#3a5a2a',
      rows: () => [
        { t: 'Owl Answer', s: this.running ? `${this.found}/4 nests - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty} dollars`, c: '#ffd23f' },
        { t: 'Start a run', s: this.running ? 'Run live' : `4 nests, finish pays ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    // Pines ringing the clearing: one merged mesh, trunks + foliage.
    const parts: THREE.BufferGeometry[] = [];
    const spots: readonly (readonly [number, number])[] = [
      [-152, -1150], [-138, -1152], [-96, -1150], [-82, -1136], [-80, -1112],
      [-92, -1092], [-122, -1090], [-146, -1094], [-156, -1122], [-80, -1126],
    ];
    for (let i = 0; i < spots.length; i++) {
      const x = spots[i][0], z = spots[i][1], y = this.yAt(x, z), h = 7 + (i % 3);
      parts.push(part(new THREE.CylinderGeometry(0.35, 0.5, 2.2, 7), 0x5a3d22, x, y + 1.1, z));
      parts.push(part(new THREE.ConeGeometry(2.6, h, 8), 0x2a4d26, x, y + 2 + h / 2, z));
      parts.push(part(new THREE.ConeGeometry(1.8, h * 0.7, 8), 0x35602f, x, y + 2 + h * 0.85, z));
    }
    // Nest bowls (flattened twig discs) at each nest.
    for (let i = 0; i < NESTS.length; i++) {
      const x = NESTS[i][0], z = NESTS[i][1], y = this.yAt(x, z);
      parts.push(part(new THREE.SphereGeometry(1.5, 10, 6), 0x6b4a26, x, y + 0.25, z, i * 1.3));
      parts.push(part(new THREE.SphereGeometry(0.5, 8, 6), 0xf2ead8, x + 0.4, y + 0.5, z - 0.3, i * 2.1));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.mergedGeo = geo;
      this.group.add(mesh);
    }
    // Perch branch by the stall.
    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 3.4, 7), mats.std({ color: 0x5a3d22, roughness: 0.9 }));
    branch.position.set(STALL[0] + 3.2, this.yAt(STALL[0] + 3.2, STALL[1] + 1.4) + 1.6, STALL[1] + 1.4);
    branch.rotation.z = Math.PI / 2.4;
    branch.castShadow = false;
    this.group.add(branch);
    this.buildOwl();
    // Dressing: stall, lamp, floodlight, neon.
    const sy = this.yAt(STALL[0], STALL[1]);
    props.add(this.group, 'stall', { x: STALL[0], y: sy, z: STALL[1], rotY: Math.PI, text: 'OWL ANSWER', color: 0x8a6a3a });
    props.add(this.group, 'lamp', { x: STALL[0] - 5, y: this.yAt(STALL[0] - 5, STALL[1] + 1), z: STALL[1] + 1, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: STALL[0] + 6, y: this.yAt(STALL[0] + 6, STALL[1] + 1), z: STALL[1] + 1, rotY: Math.PI, color: 0x9feaff });
    props.add(this.group, 'neon', { x: STALL[0], y: sy + 4.2, z: STALL[1] - 2.2, text: 'HOOT', color: 0xffc93c });
  }

  private buildOwl() {
    const body = new THREE.Group();
    const by = this.yAt(STALL[0] + 3.2, STALL[1] + 1.4) + 1.85;
    body.position.set(STALL[0] + 3.2, by, STALL[1] + 1.4);
    const feather = mats.std({ color: 0x6b5230, roughness: 0.9 });
    const belly = mats.std({ color: 0xd8c49a, roughness: 0.9 });
    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), feather);
    torso.scale.set(1, 1.15, 0.9); torso.castShadow = false;
    const chest = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), belly);
    chest.position.set(0, -0.08, 0.18); chest.scale.set(0.9, 1.15, 0.6); chest.castShadow = false;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.08, 0.6), feather);
    tail.position.set(0, -0.32, -0.45); tail.rotation.x = 0.35; tail.castShadow = false;
    const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.07, 0.35), feather);
    wingL.position.set(-0.48, 0.12, 0); wingL.rotation.z = 0.25; wingL.castShadow = false;
    const wingR = wingL.clone(); wingR.position.x = 0.48; wingR.rotation.z = -0.25;
    body.add(torso, chest, tail, wingL, wingR);
    const head = new THREE.Group();
    head.position.set(0, 0.62, 0.05);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 10), feather);
    skull.castShadow = false;
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), belly);
    face.position.set(0, -0.02, 0.1); face.scale.set(1, 0.9, 0.6); face.castShadow = false;
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.28, 8), mats.std({ color: 0xe8a820, roughness: 0.5 }));
    beak.position.set(0, -0.06, 0.36); beak.rotation.x = Math.PI / 2; beak.castShadow = false;
    const eyeMat = mats.basic({ color: 0xffe98a });
    const eyeGeo = new THREE.SphereGeometry(0.07, 8, 6);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat); eyeL.position.set(-0.12, 0.05, 0.24);
    const eyeR = eyeL.clone(); eyeR.position.x = 0.12;
    head.add(skull, face, beak, eyeL, eyeR);
    body.add(head);
    body.rotation.y = Math.PI;
    this.group.add(body);
    this.owlBaseY = body.position.y;
    this.owlBody = body;
    this.owlHead = head;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private target(): number { return this.order[this.found] ?? -1; }

  start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'owl answer entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.found = 0; this.wrongHoots = 0; this.timeLeft = DURATION;
    this.hootCool = 0; this.answerT = -1; this.lastRate = 0;
    for (let i = 0; i < NESTS.length; i++) this.rings.setColorAt(i, _c.setHex(RING_IDLE));
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'owl-answer', text: 'Owl Answer: hoot, listen, follow the pitch' });
    this.game.hud.toast('OWL ANSWER', `${keyHint('E', true)} to hoot - high pitch is ahead, low is behind`);
    this.setHud('HOOT AND LISTEN - PITCH POINTS THE WAY');
  }

  stop(ok = false) {
    if (!this.running) return;
    this.running = false;
    this.answerT = -1;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'owl-answer' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'owl answer complete' });
      this.game.hud.toast('ALL 4 NESTS FOUND', `+${PAY.job} dollars`);
      if (this.wrongHoots === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'owl answer flawless' });
        this.game.hud.toast('FLAWLESS BY EAR', `+${PAY.score} dollars - no wrong hoots`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'owl-answer' });
    }
  }

  private hoot() {
    if (!this.running || this.hootCool > 0) return;
    this.hootCool = HOOT_COOL;
    const p = this.game.player.position;
    _pos.set(p.x, p.y + 1.2, p.z);
    (this.game as any).audio?.play(HOOT_FILE, { volume: 0.5, rate: 1.15, position: _pos });
    const dx = p.x - CX, dz = p.z - CZ;
    if (dx * dx + dz * dz > CLEAR_R * CLEAR_R) {
      // Hooting in the open: the woods stay silent, and someone heard you.
      this.wrongHoots++;
      const lost = takeUpTo(this.game, PAY.petty, 'owl hoot in the open');
      this.game.wanted.addHeat(20);
      this.game.hud.toast('HOOT IN THE OPEN', lost > 0 ? `-${lost} dollars, +20 heat - hoot inside the clearing` : '+20 heat - hoot inside the clearing');
      this.setHud('THE WOODS STAY SILENT - HOOT INSIDE THE CLEARING');
      return;
    }
    const t = this.target();
    if (t < 0) return;
    const nest = NESTS[t];
    const ndx = nest[0] - p.x, ndz = nest[1] - p.z;
    const dist = Math.hypot(ndx, ndz);
    const bearing = wrapAngle(Math.atan2(ndx, ndz) - this.game.player.facing);
    // Pitch = direction relative to facing: ahead high, behind low, sides mid.
    const rate = Math.round((1.08 + 0.42 * Math.cos(bearing)) * 100) / 100;
    this.lastRate = rate;
    const delay = Math.min(0.9, dist / 35);
    _pos.set(nest[0], this.yAt(nest[0], nest[1]) + 1.2, nest[1]);
    const vol = Math.max(0.35, 0.85 - dist * 0.008);
    (this.game as any).audio?.play(ANSWER_FILE, { volume: vol, rate, delay, position: _pos });
    (this.game as any).audio?.play(ANSWER_FILE, { volume: vol * 0.85, rate: Math.max(0.5, rate * 0.94), delay: delay + 0.3, position: _pos });
    this.answerT = 2.5;
    this.owlT = 0;
    this.rings.setColorAt(t, _c.setHex(RING_TARGET));
    this.setHud(`ANSWER: ${pitchWord(rate)}  ${this.found}/4`);
  }

  private reachNest(i: number) {
    if (!this.running) return;
    const p = this.game.player.position;
    if ((p.x - NESTS[i][0]) ** 2 + (p.z - NESTS[i][1]) ** 2 > NEST_R * NEST_R) return;
    if (i !== this.target()) return; // not the answering nest yet: keep listening
    this.found++;
    this.rings.setColorAt(i, _c.setHex(RING_DONE));
    _pos.set(NESTS[i][0], this.yAt(NESTS[i][0], NESTS[i][1]) + 1, NESTS[i][1]);
    (this.game as any).audio?.play(ANSWER_FILE, { volume: 0.6, rate: 1.4, position: _pos });
    this.answerT = -1;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'owl nest found' });
    if (this.found >= NESTS.length) { this.stop(true); return; }
    this.game.hud.toast(`NEST ${this.found}/4`, `+${PAY.petty} dollars - hoot for the next`);
    this.setHud('NEST FOUND - HOOT FOR THE NEXT');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Owl idle sway + answer head-turn, cheap and local.
    if (this.owlBody && this.owlHead) {
      this.owlT += d;
      this.owlBody.position.y = this.owlBaseY + Math.sin(this.owlT * 2.1) * 0.02;
      if (this.answerT >= 0) {
        this.answerT -= d;
        this.owlHead.rotation.y = Math.sin(this.owlT * 14) * 0.35;
        this.owlHead.rotation.x = -0.18;
        if (this.answerT < 0) { this.owlHead.rotation.y = 0; this.owlHead.rotation.x = 0; }
      } else {
        this.owlHead.rotation.y = Math.sin(this.owlT * 0.7) * 0.25;
        this.owlHead.rotation.x = 0;
      }
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && (p.x - STALL[0]) ** 2 + (p.z - STALL[1]) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'owl-answer-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
          label: `Owl Answer - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.setHud(`OWL ANSWER ${OPEN_H}:00-${CLOSE_H}:00 - HOOT BY EAR, 4 NESTS`);
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.hootCool = Math.max(0, this.hootCool - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (this.game.player.vehicle) {
      this.setHud(`OWL ANSWER - ON FOOT ONLY  ${this.found}/4`);
    } else {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 90 * 90) {
        (this.game as any).interact?.offer({
          id: 'owl-answer-hoot', x: p.x, y: p.y + 1, z: p.z, r: 6, priority: 5, hold: 0.35,
          label: 'Hoot - listen for the answer', act: () => this.hoot(),
        });
      }
      for (let i = 0; i < NESTS.length; i++) {
        if (i !== this.target()) continue;
        if ((p.x - NESTS[i][0]) ** 2 + (p.z - NESTS[i][1]) ** 2 < NEST_R * NEST_R) this.reachNest(i);
      }
      if (this.answerT < 0 && this.lastRate === 0) {
        const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
        this.setHud(`OWL ANSWER ${mm}:${String(ss).padStart(2, '0')} - HOOT, FOLLOW THE PITCH  ${this.found}/4`);
      }
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      found: this.found,
      wrongHoots: this.wrongHoots,
      timeLeft: Math.round(this.timeLeft),
      lastRate: this.lastRate,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.answerT = -1;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.rings.dispose();
    this.stallRing.remove();
    this.hud?.remove();
    delete (this.game as any).owlAnswer;
  }
}
