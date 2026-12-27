/**
 * S1374 - Handcart Race. The fun is balance on a moving cart: a full crate
 * stack shifts with every turn and crowd bump, so a sharp turn spills fruit
 * and a slow turn loses the race to a rival cart. 09:00-18:00 on the market
 * loop around (-124, 348) in the beach park. Push the cart (W / tap Push), keep the tilt meter
 * under 60% (A / D or lean taps), and reach 3 market gates in order. Each
 * gate pays PAY.petty, finishing pays PAY.gig. One cart, one rival cart,
 * at most 8 crowd peds (6 local), one blip, 1 Hz tilt check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -124, CZ = 348, NEAR = 300;
const RACE_S = 180;
const START = { x: -140, z: 356 };
const WP: { x: number; z: number }[] = [
  { x: -140, z: 356 }, { x: -108, z: 356 }, { x: -108, z: 388 }, { x: -140, z: 388 },
];
const GATES: { x: number; z: number; name: string }[] = [
  { x: -108, z: 356, name: 'East Gate' },
  { x: -108, z: 388, name: 'South Gate' },
  { x: -140, z: 388, name: 'West Gate' },
];
const PED_SPOTS: { x: number; z: number }[] = [
  { x: -124, z: 350 }, { x: -116, z: 350 }, { x: -144, z: 372 }, { x: -104, z: 372 },
  { x: -124, z: 392 }, { x: -132, z: 392 },
];

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

interface Ped { m: CharacterModel; hx: number; hz: number; x: number; z: number }

export class HandcartRace implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private cart = new THREE.Group();
  private load!: THREE.Group;
  private rival = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private handles: InstHandle[] = [];
  private blip: Blip = { x: START.x, z: START.z, color: '#ffd23f', size: 10 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private segStart = new Float64Array(4);
  private segLen = new Float64Array(4);
  private totalLen = 0;
  private gateS = new Float64Array(3);

  private active = false;
  private s = 0;
  private speed = 0;
  private lean = 0;
  private leanV = 0;
  private boostT = 0;
  private gateIdx = 0;
  private crates = 6;
  private timeLeft = RACE_S;
  private rivalS = 0;
  private rivalGate = 0;
  private bumpCd = 0;
  private secAcc = 0;
  private bumped = new Uint8Array(3);
  private peds: Ped[] = [];
  private wins = 0;

  constructor(private game: Game) {
    (game as any).handcartRace = this;
    this.group.name = 'handcart-race';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 4; i++) {
      const a = WP[i], b = WP[(i + 1) % 4];
      this.segStart[i] = i === 0 ? 0 : this.segStart[i - 1] + this.segLen[i - 1];
      this.segLen[i] = Math.hypot(b.x - a.x, b.z - a.z);
    }
    this.totalLen = this.segStart[3] + this.segLen[3];
    for (let g = 0; g < 3; g++) {
      for (let i = 0; i < 4; i++) {
        if (Math.abs(WP[(i + 1) % 4].x - GATES[g].x) < 0.01 && Math.abs(WP[(i + 1) % 4].z - GATES[g].z) < 0.01) {
          this.gateS[g] = this.segStart[i] + this.segLen[i];
        }
      }
    }
    this.build();
    this.buildCrowd();
    this.parkCart();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'DOWNED'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'handcart', name: 'HANDCART', glyph: 'H', bg: '#c96a1e', rows: () => [
        { t: 'Handcart Race', s: this.active ? `Gate ${this.gateIdx + 1}/3 - ${Math.ceil(this.timeLeft)}s left` : '09:00-18:00 in the beach park', c: '#ffd23f' },
        { t: 'Start a race', s: `3 gates pay ${PAY.petty} each, finish ${PAY.gig} dollars`, act: () => this.start() },
      ] });
    }
  }

  private box(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number): THREE.BufferGeometry {
    const g = paint(new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(), color);
    g.translate(x, y, z);
    return g;
  }

  private build() {
    // Market stalls along the start road (one merged mesh, vertex colours).
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const sx = -136 + i * 12;
      parts.push(this.box(sx, 1.1, 350, 5, 2.2, 3.4, i % 2 ? 0x8a5a3a : 0x5a7a4a));
      parts.push(this.box(sx, 2.45, 350, 5.8, 0.14, 4.2, i % 2 ? 0xffd23f : 0xff6a4d));
      parts.push(this.box(sx - 1.6, 0.55, 350, 1, 1.1, 1, 0xd96a2a));
      parts.push(this.box(sx + 1.6, 0.55, 350, 1, 1.1, 1, 0x2a9a5a));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.cart = this.makeCart(0x2a6fd8, 0xffd23f);
    this.load = this.cart.userData.load as THREE.Group;
    this.group.add(this.cart);
    this.rival = this.makeCart(0xd83a2a, 0x39d8ff);
    this.rival.visible = false;
    this.group.add(this.rival);
    for (let i = 0; i < 3; i++) {
      const h = inst.add('hoop', { x: GATES[i].x, y: 1.2, z: GATES[i].z, scale: 3.2, color: 0xffd23f, owner: this.group });
      h.set(GATES[i].x, 1.2, GATES[i].z, 3.2, Math.atan2(1, 0));
      this.handles.push(h);
    }
    this.handles.push(inst.add('ring', { x: START.x, y: 0.05, z: START.z, scale: 3, color: 0xffd23f, owner: this.group }));
  }

  private makeCart(body: number, crate: number): THREE.Group {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.box(0, 0.55, 0, 1.4, 0.12, 2.2, body));
    parts.push(this.box(0, 0.3, 0, 1.3, 0.45, 2.1, 0x6b4a2a));
    parts.push(this.box(-0.75, 0.65, -1.25, 0.08, 0.08, 1.6, 0x888888));
    parts.push(this.box(0.75, 0.65, -1.25, 0.08, 0.08, 1.6, 0x888888));
    const w1 = paint(new THREE.CylinderGeometry(0.32, 0.32, 0.12, 10).toNonIndexed(), 0x222222);
    w1.applyMatrix4(new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(-0.72, 0.32, 0.8));
    const w2 = w1.clone(); w2.applyMatrix4(new THREE.Matrix4().makeTranslation(1.44, 0, 0));
    parts.push(w1, w2);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    const load = new THREE.Group();
    const cparts: THREE.BufferGeometry[] = [];
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
      cparts.push(this.box(-0.42 + c * 0.42, 0.85 + r * 0.55, -0.55 + (r ? 0.45 : -0.45), 0.38, 0.5, 0.55, r ? 0xff8a3c : crate));
    }
    const cmerged = mergeGeometries(cparts, false);
    cparts.forEach((p) => p.dispose());
    if (cmerged) {
      this.geos.push(cmerged);
      const cm = new THREE.Mesh(cmerged, mats.std({ vertexColors: true, roughness: 0.8 }));
      cm.castShadow = false;
      load.add(cm);
    }
    load.position.set(0, 0.25, 0.1);
    g.add(load);
    g.userData.load = load;
    return g;
  }

  private buildCrowd() {
    for (let i = 0; i < PED_SPOTS.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.13 + i * 0.11));
      m.object.position.set(PED_SPOTS[i].x, 0, PED_SPOTS[i].z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ m, hx: PED_SPOTS[i].x, hz: PED_SPOTS[i].z, x: PED_SPOTS[i].x, z: PED_SPOTS[i].z });
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  private posAt(s: number, out: { x: number; z: number; yaw: number }) {
    let d = ((s % this.totalLen) + this.totalLen) % this.totalLen;
    let i = 0;
    while (i < 3 && d >= this.segStart[i + 1]) i++;
    const t = (d - this.segStart[i]) / this.segLen[i];
    const a = WP[i], b = WP[(i + 1) % 4];
    out.x = a.x + (b.x - a.x) * t;
    out.z = a.z + (b.z - a.z) * t;
    out.yaw = Math.atan2(b.x - a.x, b.z - a.z);
  }

  private parkCart() {
    this.cart.position.set(START.x, 0, START.z);
    this.cart.rotation.set(0, Math.PI / 2, 0);
    this.load.rotation.set(0, 0, 0);
    this.rival.visible = false;
    this.refreshGates();
  }

  private refreshGates() {
    for (let i = 0; i < 3; i++) {
      const h = this.handles[i];
      if (!h) continue;
      h.setColor(i < this.gateIdx ? 0x3cdc5a : i === this.gateIdx ? 0xffd23f : 0x888888);
      h.setVisible(this.active || i === this.gateIdx);
    }
  }

  private sound(path: string, volume: number, x: number, z: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(x, 1, z) });
  }

  start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('MARKET CLOSED', 'Handcart races run 09:00-18:00'); return; }
    this.game.feature('Pedestrians');
    this.active = true;
    this.s = 0; this.speed = 0; this.lean = 0; this.leanV = 0; this.boostT = 0;
    this.gateIdx = 0; this.crates = 6; this.timeLeft = RACE_S;
    this.rivalS = -6; this.rivalGate = 0; this.bumpCd = 0; this.secAcc = 0;
    this.bumped.fill(0);
    this.rival.visible = true;
    this.refreshGates();
    this.game.bus.emit('mission', { kind: 'start', id: 'handcart-race', text: 'Race 3 market gates - keep the load level' });
    this.game.hud.toast('HANDCART RACE', `3 gates, each ${PAY.petty} dollars - finish pays ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, START.x, START.z);
  }

  stop() { if (this.active) this.end(false, 'Race stopped'); }

  private end(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.rival.visible = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'handcart-race', text: why });
    this.game.hud.toast(win ? 'RACE WON' : 'RACE OVER', why);
    if (win) this.wins++;
    this.parkCart();
    this.setHud('');
  }

  private tiltPct(): number { return Math.min(100, Math.round((Math.abs(this.lean) / 1.15) * 100)); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }

    // Crowd parts for the cart (and for the player at the start line).
    if (true) {
      for (const p of this.peds) {
        if (this.active) this.posAt(this.s, this._pp);
        else { this._pp.x = this.cart.position.x; this._pp.z = this.cart.position.z; }
        const ddx = p.x - this._pp.x, ddz = p.z - this._pp.z;
        const dd = Math.hypot(ddx, ddz);
        let tx = p.hx, tz = p.hz;
        if (dd < 7 && dd > 0.01) { tx = p.hx + (ddx / dd) * 3.5; tz = p.hz + (ddz / dd) * 3.5; }
        const moving = Math.abs(tx - p.x) > 0.05 || Math.abs(tz - p.z) > 0.05;
        if (moving) {
          const step = Math.min(1.8 * d, Math.hypot(tx - p.x, tz - p.z));
          const il = 1 / (Math.hypot(tx - p.x, tz - p.z) || 1);
          p.x += (tx - p.x) * il * step; p.z += (tz - p.z) * il * step;
          p.m.object.position.set(p.x, 0, p.z);
          p.m.object.rotation.y = Math.atan2(tx - p.x, tz - p.z);
          p.m.locomote(1.8); p.m.update(d);
        } else {
          p.x += (p.hx - p.x) * Math.min(1, d * 1.5); p.z += (p.hz - p.z) * Math.min(1, d * 1.5);
          p.m.object.position.set(p.x, 0, p.z);
          p.m.object.rotation.y = Math.atan2(this._pp.x - p.x, this._pp.z - p.z);
          p.m.update(d);
        }
      }
    }

    const player = this.game.player;
    if (!this.active) {
      this.setHud('');
      const nearStart = (player.position.x - START.x) ** 2 + (player.position.z - START.z) ** 2 < 36;
      if (!player.vehicle && !this.game.dead && nearStart) {
        if (this.inHours()) {
          (this.game as any).interact?.offer({ id: 'handcart-start', x: START.x, y: 1, z: START.z, r: 6, priority: 6, label: `Race the handcart loop - finish pays ${PAY.gig} dollars`, act: () => this.start() });
          this.setHud(`HANDCART RACE - 3 gates, each ${PAY.petty} dollars, finish ${PAY.gig} dollars - wins ${this.wins}`);
        } else {
          (this.game as any).interact?.offer({ id: 'handcart-closed', x: START.x, y: 1, z: START.z, r: 6, priority: 3, label: 'Handcart races 09:00-18:00', act: () => this.game.hud.toast('MARKET CLOSED', 'Handcart races run 09:00-18:00') });
          this.setHud('Handcart Race - open 09:00-18:00');
        }
      }
      this.blip.x = START.x; this.blip.z = START.z;
      this.game.frameBlips.push(this.blip);
      return;
    }

    // --- Live race ---
    this.timeLeft -= d;
    this.boostT = Math.max(0, this.boostT - d);
    this.bumpCd = Math.max(0, this.bumpCd - d);
    if (this.timeLeft <= 0) { this.end(false, `Time up - ${this.gateIdx}/3 gates`); return; }

    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const pushing = typeof this.game.input?.down === 'function' && this.game.input.down('KeyW');
    if (pushing && this.boostT <= 0) this.boostT = 2.5;

    // Turn demand: heading change of the next corner within reach, scaled by speed.
    this.posAt(this.s, this._pp);
    let demand = 0;
    for (let i = 0; i < 4; i++) {
      const distTo = ((this.segStart[i] + this.segLen[i] - this.s) % this.totalLen + this.totalLen) % this.totalLen;
      if (distTo > 2 && distTo < 14) {
        const a = WP[i], b = WP[(i + 1) % 4], c = WP[(i + 2) % 4];
        const turn = Math.atan2(c.x - b.x, c.z - b.z) - Math.atan2(b.x - a.x, b.z - a.z);
        demand = Math.sin(turn) * Math.min(1, distTo / 14 + 0.3);
        break;
      }
    }
    this.leanV += (demand * 2.4 - this.lean * 7 - this.leanV * 2.4 + axis * 4.6 + Math.sin(this.game.time * 1.3) * 0.35) * d;
    this.lean = Math.max(-1.35, Math.min(1.35, this.lean + this.leanV * d));

    let target = this.boostT > 0 ? 7.4 : 4.6;
    if (this.tiltPct() > 60) target *= 0.82; // sharp tilt, slow push - the rival gains
    this.speed += (target - this.speed) * Math.min(1, d * 1.6);
    this.s += this.speed * d;

    this.posAt(this.s, this._pp);
    this.cart.position.set(this._pp.x, 0.02, this._pp.z);
    this.cart.rotation.set(0, this._pp.yaw, 0);
    this.load.rotation.z = -this.lean * 0.55;
    this.load.rotation.x = demand * 0.18;
    // Player pushes from behind.
    player.position.set(this._pp.x - Math.sin(this._pp.yaw) * 1.7, 0, this._pp.z - Math.cos(this._pp.yaw) * 1.7);
    player.facing = this._pp.yaw;

    // Rival: faster on straights, cuts corners (pulled inside), bumps once per gate.
    const rPrev = this.rivalS;
    this.rivalS += d * (this.rivalNearCorner() ? 4.2 : 6.1);
    this.posAt(this.rivalS, this._rp);
    const cut = this.rivalNearCorner() ? 1.8 : 0;
    this.rival.position.set(this._rp.x - Math.cos(this._rp.yaw) * cut, 0.02, this._rp.z + Math.sin(this._rp.yaw) * cut);
    this.rival.rotation.set(0, this._rp.yaw, 0);
    for (let g = 0; g < 3; g++) {
      if (!this.bumped[g] && rPrev < this.gateS[g] && this.rivalS >= this.gateS[g]) {
        this.rivalGate = Math.max(this.rivalGate, g + 1);
        if (this.gateIdx <= g && this.bumpCd <= 0) {
          this.bumped[g] = 1; this.bumpCd = 3;
          this.leanV += (this.lean >= 0 ? -1 : 1) * 2.4;
          this.speed = Math.max(2, this.speed - 2);
          this.game.hud.toast('RIVAL BUMP', 'The rival cart shouldered you - lean back!');
          this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', 0.5, this._pp.x, this._pp.z);
        }
      }
    }
    if (this.rivalS >= this.totalLen && this.s < this.totalLen) { this.end(false, 'Rival finished first'); return; }

    // Gates in order.
    if (this.gateIdx < 3 && this.s >= this.gateS[this.gateIdx]) {
      const g = GATES[this.gateIdx];
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'handcart gate' });
      this.game.hud.toast(`${g.name} CLEAR`, `+${PAY.petty} dollars - ${3 - this.gateIdx - 1} gates left`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, g.x, g.z);
      this.gateIdx++;
      this.refreshGates();
    } else if (this.gateIdx >= 3 && this.s >= this.totalLen) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'handcart race finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'handcart-race', text: `Finished with ${this.crates}/6 crates` });
      this.end(true, `Finished with ${this.crates}/6 crates - +${PAY.gig} dollars`);
      return;
    }

    // Offers: push while stable, lean while tilting (arbiter shows one).
    if (this.tiltPct() > 40) {
      if (this.lean >= 0) (this.game as any).interact?.offer({ id: 'handcart-lean-left', x: this._pp.x, y: 1, z: this._pp.z, r: 6, priority: 8, label: 'Lean left - save the load', act: () => { this.leanV -= 3.2; this.lean -= 0.2; } });
      else (this.game as any).interact?.offer({ id: 'handcart-lean-right', x: this._pp.x, y: 1, z: this._pp.z, r: 6, priority: 8, label: 'Lean right - save the load', act: () => { this.leanV += 3.2; this.lean += 0.2; } });
    } else {
      (this.game as any).interact?.offer({ id: 'handcart-push', x: this._pp.x, y: 1, z: this._pp.z, r: 6, priority: 7, label: 'Push the cart - hold pace', act: () => { this.boostT = 2.5; } });
    }

    this.blip.x = GATES[Math.min(2, this.gateIdx)].x; this.blip.z = GATES[Math.min(2, this.gateIdx)].z;
    this.game.frameBlips.push(this.blip);

    // 1 Hz: tilt verdict, crowd bump, HUD.
    this.secAcc += d;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      if (Math.abs(this.lean) >= 1.05) {
        this.crates = Math.max(0, this.crates - 1);
        this.lean = 0; this.leanV = 0; this.speed = Math.max(2, this.speed - 1.5);
        this.game.hud.toast('CRATES SPILL', `${this.crates}/6 crates left - turn gentler`);
        this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.5, this._pp.x, this._pp.z);
        if (this.crates <= 0) { this.end(false, 'Load spilled - no crates left'); return; }
      } else if (Math.abs(this.lean) > 0.85) {
        this.lean *= 0.55; this.leanV *= 0.5;
      }
      // Crowd bump: city peds first, local crowd as fallback.
      const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      let bumped = false;
      for (const p of peds) {
        if (Math.abs(p.position.x - this._pp.x) < 3 && Math.abs(p.position.z - this._pp.z) < 3) { bumped = true; break; }
      }
      if (!bumped) for (const p of this.peds) {
        if (Math.abs(p.x - this._pp.x) < 3 && Math.abs(p.z - this._pp.z) < 3) { bumped = true; break; }
      }
      if (bumped) {
        this.leanV += (Math.random() < 0.5 ? -1 : 1) * 1.6;
        (this.game as any).pedestrians?.scare?.(this.cart.position, 10);
        this.game.hud.toast('CROWD PARTS', 'A shoulder in the crowd - lean to correct');
      }
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    this.setHud(`HANDCART GATE ${Math.min(3, this.gateIdx + 1)}/3  TILT ${this.tiltPct()}%  CRATES ${this.crates}/6  ${mm}:${String(ss).padStart(2, '0')}  RIVAL GATE ${Math.min(3, this.rivalGate + 1)}/3`);
  }

  private rivalNearCorner(): boolean {
    for (let i = 0; i < 4; i++) {
      const distTo = ((this.segStart[i] + this.segLen[i] - this.rivalS) % this.totalLen + this.totalLen) % this.totalLen;
      if (distTo > 0 && distTo < 9) return true;
    }
    return false;
  }

  private _pp = { x: 0, z: 0, yaw: 0 };
  private _rp = { x: 0, z: 0, yaw: 0 };

  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.gateIdx, tilt: this.tiltPct(), crates: this.crates, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), rivalGate: this.rivalGate, open: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const h of this.handles) h.remove();
    this.handles.length = 0;
    this.hud?.remove();
    delete (this.game as any).handcartRace;
  }
}
