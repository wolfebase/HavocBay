/**
 * S3474 - Lagoon Stroke Choice, lagoon rebuild. Isla Fortuna lagoon, 10:00-18:00.
 * A wooden canoe pulled up on the sand bank at (-274, 1693), a landing stage on
 * posts, two paddle racks, and a 4-leg channel running north through turquoise
 * shallows past bobbing buoys. The stroke has a side: paddling on the wind-free
 * side (leeward, opposite the push) cuts the wind, paddling on the wind side
 * fights it. Gusts flip the wind, so you switch sides twice in a run. A leg
 * stroked mostly on the wind-free side pays double; a leg stroked mostly on the
 * wind side costs 10 s. Strokes are tap offers (phones) and A/D (desktop).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -274, CZ = 1693;            // channel centre / start ring
const STALL_X = -262, STALL_Z = 1693;  // stall on the east bank
const BANK_X = -266, BANK_Z = 1700;    // beached canoe spot
const NEAR = 400, RUN_S = 300, LEGS = 4, LEG_SPACING = 45, HALF_W = 7;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
function box(parts: THREE.BufferGeometry[], hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
  const g = flat(new THREE.BoxGeometry(w, h, d));
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class LagoonStrokeChoice implements System {
  static anchor = { x: CX, z: CZ, r: 180 };
  private group = new THREE.Group();
  private canoe!: THREE.Mesh;
  private canoeGeo: THREE.BufferGeometry | null = null;
  private bankGeo: THREE.BufferGeometry | null = null;
  private paddleGeo: THREE.BufferGeometry | null = null;
  private paddle!: THREE.Mesh;
  private lampHead: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x223344, emissive: 0x66ddff, emissiveIntensity: 1 });
  private buoys!: InstBatch;
  private gates: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#2fd8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private waterY = -0.6;
  private deckY = 2;
  private cx = CX; private cz = CZ;
  private vx = 0; private boost = 0;
  private timeLeft = RUN_S; private leg = 0; private clean = 0; private legPay = 0;
  private legGood = 0; private legBad = 0;
  private windX = 1.5; private windZ = 0.8; private windS = 2;
  private gustT = 0; private gustNext = 14; private gustPen = false;
  private gustWindX = 0; private gustWindZ = 0;
  private checkAcc = 0; private missCd = 0; private strokeCd = 0; private paddleT = 0;
  private lastStroke: 'L' | 'R' | '' = '';

  constructor(private game: Game) {
    (game as any).lagoonStrokeChoice = this;
    try { const w = game.city.waterLevel(CX, CZ); if (typeof w === 'number' && Number.isFinite(w)) this.waterY = w; } catch { /* sea fallback */ }
    try { const g = game.city.heightAt(STALL_X, STALL_Z); if (Number.isFinite(g)) this.deckY = Math.max(g, this.waterY + 1.0); } catch { this.deckY = this.waterY + 1.6; }
    this.group.name = 'lagoon-stroke-choice';
    this.buildBank();
    this.buildCanoe();
    this.buildProps();
    this.buoys = inst.batch('sphere', 18, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.4, 0.4) });
    for (let i = 0; i < 9; i++) for (let s = 0; s < 2; s++) {
      _m.makeTranslation(CX + (s ? HALF_W + 1.5 : -HALF_W - 1.5), this.waterY + 0.15, CZ - 10 - i * 20);
      this.buoys.setMatrixAt(i * 2 + s, _m);
      this.buoys.setColorAt(i * 2 + s, _c.setHex(i % 2 ? 0xff8c1a : 0x2fd8ff));
    }
    this.startRing = inst.add('ring', { x: CX, y: this.waterY + 0.08, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.group });
    for (let i = 0; i < LEGS; i++)
      this.gates.push(inst.add('ring', { x: CX, y: this.waterY + 0.08, z: CZ - LEG_SPACING * (i + 1), scale: 4, color: 0x6fb7ff, owner: this.group }));
    this.game.gfx.scene.add(this.group);
    const hud = document.createElement('div');
    hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(hud);
    this.hud = hud;
    this.registerPhone();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active; }

  /** One merged vertex-colour mesh: turquoise shallows, sand slope, coral, stage on posts, paddle racks, rope. */
  private buildBank() {
    const p: THREE.BufferGeometry[] = [];
    const shallow = flat(new THREE.CircleGeometry(1, 24));
    shallow.scale(16, 92, 1); shallow.rotateX(-Math.PI / 2);
    shallow.translate(CX - 2, this.waterY + 0.06, CZ - 84);
    p.push(tint(shallow, 0x2ec4c9));
    // Gentle sand slope from the bank down to the water, east of the channel.
    for (let i = 0; i < 5; i++) box(p, i % 2 ? 0xe6c98f : 0xdec288, 3.2, 0.5, 22, -266 + i * 3.4, this.deckY - 0.25 - i * 0.32, CZ - 6, 0);
    // Coral clusters along the water edge.
    const corals: Array<[number, number]> = [[-281, CZ + 2], [-268, CZ - 14], [-281, CZ - 34], [-269, CZ - 58], [-281, CZ - 84], [-270, CZ - 108]];
    for (let i = 0; i < corals.length; i++) {
      const [x, z] = corals[i];
      const g = flat(new THREE.IcosahedronGeometry(0.55 + (i % 3) * 0.22, 0));
      g.translate(x, this.waterY + 0.3, z);
      p.push(tint(g, i % 2 ? 0xff7a59 : 0xff9e9e));
      const g2 = flat(new THREE.BoxGeometry(0.9, 0.35, 0.9));
      g2.translate(x + 1.1, this.waterY + 0.15, z + 0.8);
      p.push(tint(g2, 0xffb27a));
    }
    // Landing stage on posts, west end at x -278, 5 m north of the start ring.
    const SZ = CZ - 5;
    for (let i = 0; i < 8; i++) box(p, i % 2 ? 0x9a7a52 : 0x8a6a44, 1.9, 0.16, 3.4, -276 + i * 1.9, this.waterY + 1.15, SZ);
    for (const dx of [-276.5, -272, -267.5]) for (const dz of [-1.4, 1.4]) box(p, 0x5a4632, 0.32, 1.6, 0.32, dx, this.waterY + 0.55, SZ + dz);
    // Lamp post on the stage (head is a separate pulsing mesh).
    box(p, 0x4a3826, 0.18, 2.6, 0.18, -277.5, this.waterY + 2.4, SZ - 1.2);
    box(p, 0x33404d, 0.5, 0.14, 0.5, -277.5, this.waterY + 3.75, SZ - 1.2);
    // Two paddle racks on the bank, each holding two paddles.
    for (const rz of [BANK_Z + 1, CZ - 6]) {
      box(p, 0x7a5c38, 0.22, 1.1, 0.22, -264.5, this.deckY + 0.55, rz - 0.5);
      box(p, 0x7a5c38, 0.22, 1.1, 0.22, -264.5, this.deckY + 0.55, rz + 0.5);
      box(p, 0x8a6a44, 0.3, 0.12, 1.5, -264.5, this.deckY + 1.05, rz);
      for (let k = 0; k < 2; k++) {
        const shaft = flat(new THREE.CylinderGeometry(0.045, 0.045, 1.9, 6));
        shaft.rotateZ(0.28); shaft.translate(-263.8, this.deckY + 1.15, rz - 0.32 + k * 0.64);
        p.push(tint(shaft, 0xb0894f));
        const blade = flat(new THREE.BoxGeometry(0.16, 0.55, 0.32));
        blade.rotateZ(0.28); blade.translate(-263.3, this.deckY + 2.0, rz - 0.32 + k * 0.64);
        p.push(tint(blade, k ? 0xffd23f : 0xff8c1a));
      }
    }
    // Rope from the beached canoe's bow to a bank post.
    const rope = flat(new THREE.CylinderGeometry(0.05, 0.05, 3.4, 5));
    rope.rotateZ(Math.PI / 2 - 0.18); rope.translate(-264.2, this.deckY + 0.55, BANK_Z - 1.6);
    p.push(tint(rope, 0xd8c9a0));
    box(p, 0x5a4632, 0.26, 0.9, 0.26, -263.4, this.deckY + 0.45, BANK_Z - 2.4);
    const m = merged(p);
    if (m) { this.bankGeo = m.geometry; this.group.add(m); }
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    head.position.set(-277.5, this.waterY + 3.9, SZ - 1.2);
    head.castShadow = false;
    this.lampHead = head;
    this.group.add(head);
  }

  private buildCanoe() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = flat(new THREE.SphereGeometry(1, 14, 9));
    hull.scale(0.55, 0.34, 2.5); hull.translate(0, 0.16, 0);
    parts.push(tint(hull, 0xb5793f)); // wooden hull
    const stripe = flat(new THREE.TorusGeometry(1.02, 0.08, 6, 16));
    stripe.scale(0.52, 1, 2.42); stripe.rotateX(Math.PI / 2); stripe.translate(0, 0.2, 0);
    parts.push(tint(stripe, 0x2fd8ff)); // turquoise stripe
    const rim = flat(new THREE.TorusGeometry(1.12, 0.07, 6, 14));
    rim.scale(0.5, 1, 2.4); rim.rotateX(Math.PI / 2); rim.translate(0, 0.34, 0);
    parts.push(tint(rim, 0xf2f4f6));
    for (const z of [-1.1, 0, 1.1]) {
      const seat = flat(new THREE.BoxGeometry(0.72, 0.1, 0.45));
      seat.translate(0, 0.34, z);
      parts.push(tint(seat, 0x9a7a52));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.canoeGeo = geo;
    this.canoe = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    this.canoe.castShadow = false;
    this.canoe.userData.hero = true;
    this.canoe.position.set(BANK_X, this.deckY + 0.35, BANK_Z);
    this.canoe.rotation.y = 0.55;
    this.group.add(this.canoe);
    const pg: THREE.BufferGeometry[] = [];
    const shaft = flat(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6));
    pg.push(tint(shaft, 0x8a6a44));
    for (const s of [-1, 1]) {
      const blade = flat(new THREE.BoxGeometry(0.18, 0.7, 0.34));
      blade.translate(0, s * 1.05, 0);
      pg.push(tint(blade, 0xffd23f));
    }
    const pgeo = mergeGeometries(pg, false);
    pg.forEach((p) => p.dispose());
    if (pgeo) {
      this.paddleGeo = pgeo;
      this.paddle = new THREE.Mesh(pgeo, mats.std({ vertexColors: true, roughness: 0.6 }));
      this.paddle.castShadow = false;
      this.paddle.visible = false;
      this.group.add(this.paddle);
    }
  }

  private buildProps() {
    props.add(this.group, 'stall', { x: STALL_X, y: this.deckY, z: STALL_Z, rotY: -Math.PI / 2, text: 'STROKE', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: STALL_X, y: this.deckY + 4.2, z: STALL_Z, rotY: -Math.PI / 2, text: 'STROKE', color: 0x2fd8ff });
    props.add(this.group, 'desk', { x: STALL_X - 3, y: this.deckY, z: STALL_Z + 4.5, rotY: -0.4, text: 'TICKETS' });
    props.add(this.group, 'lamp', { x: STALL_X - 4, y: this.deckY, z: STALL_Z - 5 });
    props.add(this.group, 'floodlight', { x: STALL_X + 4, y: this.deckY, z: STALL_Z - 6, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: STALL_X - 6, y: this.deckY, z: STALL_Z - 5, rotY: Math.PI / 2 });
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'lagoon-stroke', name: 'STROKE', glyph: 'S', bg: '#0e7a9e',
      rows: () => [
        { t: 'Lagoon Stroke Choice', s: this.active ? `Leg ${this.leg + 1} of 4 - ${Math.ceil(this.timeLeft)}s, wind ${this.windX >= 0 ? 'EAST' : 'WEST'}` : this.open() ? 'Open 10:00-18:00 - wind-free legs pay double' : 'Closed - opens 10:00', c: '#9be8ff' },
        { t: 'Start a paddle', s: this.active ? 'Paddling' : `${PAY.gig} dollars max`, act: () => this.start() },
        { t: 'Stroke left', s: this.goodSide() === 'L' ? 'Wind-free side - pays double' : 'Wind side', act: () => this.stroke('L') },
        { t: 'Stroke right', s: this.goodSide() === 'R' ? 'Wind-free side - pays double' : 'Wind side', act: () => this.stroke('R') },
      ],
    });
  }

  private windSample() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && Number.isFinite(w.x) && Number.isFinite(w.z)) {
      this.windX = w.x; this.windZ = w.z; this.windS = Math.hypot(w.x, w.z);
    } else {
      const a = this.game.time * 0.05;
      this.windS = 2.5 + Math.sin(this.game.time * 0.07) * 1.2;
      this.windX = Math.cos(a) * this.windS; this.windZ = Math.sin(a) * this.windS;
    }
    if (this.windS < 0.2) { this.windX = 1.2; this.windZ = 0.4; this.windS = 1.26; }
    if (this.gustT > 0) { this.windX = this.gustWindX; this.windZ = this.gustWindZ; this.windS = Math.hypot(this.gustWindX, this.gustWindZ); }
  }

  private goodSide(): 'L' | 'R' { return this.windX >= 0 ? 'L' : 'R'; } // push east -> stroke left (leeward)

  start() {
    if (this.disposed || this.active || !this.open() || this.game.dead) return;
    this.active = true; this.timeLeft = RUN_S; this.leg = 0; this.clean = 0; this.legPay = 0;
    this.legGood = 0; this.legBad = 0;
    this.cx = CX; this.cz = CZ; this.vx = 0; this.boost = 0;
    this.gustNext = 12 + Math.random() * 4; this.gustT = 0; this.gustPen = false;
    this.checkAcc = 0; this.missCd = 0; this.strokeCd = 0;
    this.windSample();
    this.game.bus.emit('mission', { kind: 'start', id: 'lagoon-stroke-choice', text: 'Paddle the wind-free side - 4 legs' });
    this.game.hud.toast('LAGOON STROKE', `Wind pushes ${this.windX >= 0 ? 'EAST' : 'WEST'} - stroke ${this.goodSide()} (wind-free) first`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.waterY + 1, CZ) }); } catch { /* no audio */ }
  }

  stop() { if (this.active) this.finish(false, 'Paddle called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.vx = 0; this.boost = 0;
    const pay = win ? this.legPay + 60 : this.legPay;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'lagoon stroke choice' });
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'lagoon-stroke-choice' });
    this.game.hud.toast(win ? 'CHANNEL BANKED' : 'PADDLE OVER', `${why} - ${this.leg}/4 legs, ${this.clean} wind-free${pay ? `, +${pay} dollars` : ''}`);
    this.setHud('');
    this.cx = BANK_X; this.cz = BANK_Z;
  }

  private stroke(side: 'L' | 'R') {
    if (!this.active || this.strokeCd > 0) return;
    this.strokeCd = 0.4; this.paddleT = 0.4; this.lastStroke = side;
    const push = this.windX >= 0 ? 1 : -1;
    const good = side === this.goodSide();
    if (good) {
      this.legGood++;
      this.vx -= push * 1.35;
      this.boost = Math.min(1.6, this.boost + 0.55);
    } else {
      this.legBad++;
      this.vx += push * 1.35;
      this.boost = Math.min(1.6, this.boost + 0.2);
      if (this.gustT > 0 && !this.gustPen) {
        this.gustPen = true; this.timeLeft -= 10;
        this.game.hud.toast('WIND DRIFT', '-10 s - stroke the wind-free side in a gust');
      }
    }
  }

  private checkDrift() {
    if (Math.abs(this.cx - CX) > HALF_W && this.missCd <= 0) {
      this.missCd = 3; this.timeLeft -= 10;
      this.game.hud.toast('CHANNEL MISS', '-10 s - paddle back to the middle');
    }
  }

  private checkLeg() {
    if (this.leg >= LEGS) return;
    const gateZ = CZ - LEG_SPACING * (this.leg + 1);
    if (this.cz > gateZ) return;
    const inChannel = Math.abs(this.cx - CX) <= HALF_W;
    let label: string;
    if (!inChannel) {
      this.timeLeft -= 10; label = `LEG ${this.leg + 1} OUT OF CHANNEL -10 s`;
      this.gates[this.leg]?.setColor(0xff4444);
    } else if (this.legGood > this.legBad && this.legGood >= 2) {
      this.legPay += 60; this.clean++;
      label = `LEG ${this.leg + 1}/4 WIND SIDE - double pay, +60 dollars`;
      this.gates[this.leg]?.setColor(0x3cdc5a);
    } else if (this.legBad > this.legGood) {
      this.timeLeft -= 10; label = `LEG ${this.leg + 1}/4 SAME SIDE -10 s, no pay`;
      this.gates[this.leg]?.setColor(0xff8844);
    } else {
      this.legPay += 30; this.clean++;
      label = `LEG ${this.leg + 1}/4 CLEAN - +30 dollars`;
      this.gates[this.leg]?.setColor(0x3cdc5a);
    }
    this.game.hud.toast(label, this.leg + 1 < LEGS ? 'Next gate 45 m north' : 'All four legs done');
    this.leg++;
    this.legGood = 0; this.legBad = 0;
    if (this.leg >= LEGS) this.finish(true, 'Channel held');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (camFar && !this.active) { this.setHud(''); return; }
    this.windSample();
    const gustMul = this.gustT > 0 ? 2.1 : 1;
    if (this.active) {
      this.timeLeft -= d; this.strokeCd -= d; this.paddleT -= d; this.missCd -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); }
      else {
        this.gustNext -= d;
        if (this.gustNext <= 0 && this.gustT <= 0) {
          this.gustWindX = -this.windX * 1.6; this.gustWindZ = -this.windZ * 1.2;
          this.gustT = 3.5; this.gustPen = false; this.gustNext = 14 + Math.random() * 6;
          this.game.hud.toast('GUST!', `Wind flips ${this.windX >= 0 ? 'west' : 'east'} - switch to stroke ${this.windX >= 0 ? 'R' : 'L'}`);
        }
        if (this.gustT > 0) this.gustT -= d;
        try {
          const inp = this.game.input;
          if (typeof inp?.axis === 'function') {
            const ax = inp.axis('KeyA', 'KeyD');
            if (ax < 0) this.stroke('L'); else if (ax > 0) this.stroke('R');
          }
        } catch { /* no input */ }
        this.vx += this.windX * 0.22 * gustMul * d;
        this.vx *= Math.max(0, 1 - 0.9 * d);
        this.cx += this.vx * d;
        this.cx = Math.max(CX - 11, Math.min(CX + 11, this.cx));
        this.boost *= Math.max(0, 1 - 0.5 * d);
        this.cz -= (2.6 + this.boost) * d;
        if (this.cz < CZ - LEG_SPACING * (LEGS + 1)) this.cz = CZ - LEG_SPACING * (LEGS + 1);
        this.checkLeg();
        if (this.active) {
          this.checkAcc += d;
          if (this.checkAcc >= 1) { this.checkAcc = 0; this.checkDrift(); }
          const inter = (this.game as any).interact;
          if (inter) {
            inter.offer({ id: 'lagoon-stroke-left', x: this.cx, y: this.waterY + 1, z: this.cz, r: 14, priority: 9, vehicleOk: true, label: `Stroke LEFT${this.goodSide() === 'L' ? ' - wind-free, pays double' : ''}`, act: () => this.stroke('L') });
            inter.offer({ id: 'lagoon-stroke-right', x: this.cx, y: this.waterY + 1, z: this.cz, r: 14, priority: 9, vehicleOk: true, label: `Stroke RIGHT${this.goodSide() === 'R' ? ' - wind-free, pays double' : ''}`, act: () => this.stroke('R') });
          }
          const next = this.leg < LEGS ? CZ - LEG_SPACING * (this.leg + 1) : this.cz;
          this.setHud(`LEG ${Math.min(this.leg + 1, LEGS)}/4 - ${Math.ceil(this.timeLeft)}s - wind ${this.windX >= 0 ? 'EAST' : 'WEST'}${this.gustT > 0 ? ' GUST' : ''} - stroke ${this.goodSide()} (wind-free)`);
          this.blip.x = CX; this.blip.z = next;
          this.game.frameBlips.push(this.blip);
        }
      }
    } else {
      const p = this.game.player;
      const nearStall = p && !this.game.dead && (p.position.x - STALL_X) ** 2 + (p.position.z - STALL_Z) ** 2 < 49;
      if (nearStall) {
        const inter = (this.game as any).interact;
        if (inter) inter.offer({ id: 'lagoon-stroke-start', x: STALL_X, y: this.deckY + 1, z: STALL_Z, r: 7, priority: 5, vehicleOk: true, label: this.open() ? `Start paddle - 4 legs, wind-free legs pay double` : 'Lagoon strokes open 10:00-18:00', act: () => this.start() });
        this.setHud(this.open() ? 'STROKE - paddle the wind-free side, double pay' : 'STROKE - opens 10:00');
      } else this.setHud('');
    }
    // Bobbing buoys (only when the camera is in range).
    if (!camFar) {
      for (let i = 0; i < 18; i++) {
        _m.makeTranslation(CX + (i % 2 ? HALF_W + 1.5 : -HALF_W - 1.5), this.waterY + 0.15 + Math.sin(this.game.time * 2 + i * 0.9) * 0.12, CZ - 10 - Math.floor(i / 2) * 20);
        this.buoys.setMatrixAt(i, _m);
      }
      this.lampMat.emissiveIntensity = this.active ? 2.2 + Math.sin(this.game.time * 5) * 1.1 : 1.1 + Math.sin(this.game.time * 3) * 0.7;
    }
    if (this.active) {
      const bob = Math.sin(this.game.time * 1.4) * 0.08;
      this.canoe.position.set(this.cx, this.waterY + 0.1 + bob, this.cz);
      this.canoe.rotation.set(Math.sin(this.game.time * 1.1) * 0.04, Math.PI, this.vx * 0.08);
      if (this.paddle) {
        this.paddle.position.set(this.cx + (this.lastStroke === 'R' ? 0.7 : -0.7), this.waterY + 0.9, this.cz);
        this.paddle.rotation.set(0, 0, this.lastStroke === 'R' ? 0.5 : -0.5);
        this.paddle.visible = this.paddleT > 0;
      }
    } else {
      this.canoe.position.set(BANK_X, this.deckY + 0.35, BANK_Z);
      this.canoe.rotation.set(0, 0.55, 0);
      if (this.paddle) this.paddle.visible = false;
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, leg: this.leg, clean: this.clean, legPay: this.legPay,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), wind: +this.windS.toFixed(1),
      windX: +this.windX.toFixed(1), goodSide: this.goodSide(), gust: this.gustT > 0,
      x: +this.cx.toFixed(1), z: +this.cz.toFixed(1), open: this.open(),
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.canoeGeo?.dispose(); this.bankGeo?.dispose(); this.paddleGeo?.dispose();
    this.lampHead?.geometry.dispose();
    this.lampMat.dispose();
    this.startRing?.remove(); this.startRing = null;
    for (const g of this.gates) g.remove();
    this.gates.length = 0;
    this.buoys?.dispose();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).lagoonStrokeChoice;
  }
}
