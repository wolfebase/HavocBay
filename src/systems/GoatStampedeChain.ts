// clearing: 24
/**
 * Goat Stampede Chain - one shout, the whole pen runs.
 * The fun is a chain reaction with legs: a shout frightens the nearest
 * goat, it charges the next goat, and the wave travels pen to pen, so you
 * set up the first fright and let the herd do the work. Flat forest plot at
 * (1880, -1410), ground y 56.4, open 09:00-17:00, 4 minutes per run.
 * PAY.petty entry; all 4 pens cleared pays PAY.job, all 4 in one shout
 * pays PAY.score too; a goat that stops to eat breaks the chain and costs
 * PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 1880, CZ = -1410, NEAR = 300, RUN_TIME = 240;
const PEN_W = 15, PEN_D = 11, GATE_HALF = 1.4;
const PENS: readonly (readonly [number, number])[] = [[-17, -14], [17, -14], [-17, 14], [17, 14]];
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

interface Goat {
  m: CharacterModel; pen: number; x: number; z: number; yaw: number; speed: number;
  state: 'calm' | 'fright' | 'bolt' | 'cleared';
  wx: number; wz: number; pause: number; eatT: number; eatCd: number;
  tx: number; tz: number; noTarget: number; boltT: number; lastLoco: number; phase: number;
}

export class GoatStampedeChain implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private goats: Goat[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private rings!: InstBatch;
  private penDone: boolean[] = [false, false, false, false];
  private penShout: number[] = [-1, -1, -1, -1];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 56.4;
  private active = false;
  private timeLeft = RUN_TIME;
  private shoutCd = 0;
  private shoutId = 0;
  private chainCount = 0;
  private chainAcc = 0;
  private chainT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 8 };

  constructor(private game: Game) {
    (game as any).goatStampedeChain = this;
    this.group.name = 'goat-stampede-chain';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.makeGoats();
    this.herd = dress(this.goats.map((g) => g.m.object), 'goat', { owner: this.group, fixed: true, scale: 1.1 });
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(8, 8, 8), color: 0xffd23f });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX + PENS[i][0], this.gy + 0.06, CZ + PENS[i][1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffd23f));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'goat-stampede', name: 'GOAT STAMPEDE', glyph: 'G', bg: '#c98a2e',
      rows: () => [
        { t: 'Goat Stampede Chain', s: this.active ? `Running - ${this.pensDone()} of 4 pens` : this.open() ? `${PAY.petty} dollars entry` : 'Open 09:00-17:00', c: '#ffd98a' },
        { t: 'Start a stampede', s: `${PAY.job} dollars for 4 pens`, act: () => this.startRun() },
      ],
    });
  }

  private pensDone(): number { let n = 0; for (const d of this.penDone) if (d) n++; return n; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private build() {
    props.add(this.group, 'stall', { x: CX - 18, y: this.gy, z: CZ - 18, rotY: Math.PI / 4, text: 'GOAT SHOUT', color: 0xd8a03a });
    props.add(this.group, 'floodlight', { x: CX - 26, y: this.gy, z: CZ + 2, rotY: Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'floodlight', { x: CX + 26, y: this.gy, z: CZ - 2, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'lamp', { x: CX - 24, y: this.gy, z: CZ - 24, color: 0xffd98a });
    props.add(this.group, 'barrier', { x: CX - 12, y: this.gy, z: CZ - 24, rotY: 0.3, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: CX + 12, y: this.gy, z: CZ + 24, rotY: -0.25, color: 0xd8322a });
    props.add(this.group, 'crates', { x: CX - 24, y: this.gy, z: CZ + 18, rotY: 0.4, color: 0x9a6a2a });
    props.add(this.group, 'sign', { x: CX - 18, y: this.gy, z: CZ - 15, rotY: Math.PI / 4, text: 'SHOUT\nTO START', color: 0xd8a03a });
    // Fences: posts + rails merged, one mesh, south wall split for a gate gap.
    const postGeo = new THREE.BoxGeometry(0.22, 1.15, 0.22);
    const railGeo = new THREE.BoxGeometry(1, 0.1, 0.1);
    const posts: THREE.BufferGeometry[] = [];
    const rails: THREE.BufferGeometry[] = [];
    const post = (x: number, z: number) => posts.push(part(postGeo, x, this.gy + 0.58, z));
    const rail = (x0: number, z0: number, x1: number, z1: number, y: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const g = railGeo.clone().toNonIndexed(); g.scale(len, 1, 1);
      g.rotateY(-Math.atan2(z1 - z0, x1 - x0)); g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
      rails.push(g);
    };
    for (const [ox, oz] of PENS) {
      const x0 = CX + ox - PEN_W / 2, x1 = CX + ox + PEN_W / 2, z0 = CZ + oz - PEN_D / 2, z1 = CZ + oz + PEN_D / 2;
      for (let x = x0; x <= x1 + 0.01; x += 3.5) { post(x, z0); post(x, z1); }
      for (let z = z0 + 3.5; z < z1; z += 3.5) { post(x0, z); post(x1, z); }
      post(CX + ox - GATE_HALF, z1); post(CX + ox + GATE_HALF, z1);
      for (const y of [this.gy + 0.55, this.gy + 1.05]) {
        rail(x0, z0, x1, z0, y); rail(x0, z1 - GATE_HALF, x0, z1, y);
        rail(x0, z0, x0, z1, y); rail(x1, z0, x1, z1, y);
        rail(x0, z0, x1, z0, y);
        rail(x0, z1, CX + ox - GATE_HALF, z1, y); rail(CX + ox + GATE_HALF, z1, x1, z1, y);
      }
    }
    const fence = mergeGeometries(posts.concat(rails), false);
    posts.forEach((g) => g.dispose()); rails.forEach((g) => g.dispose()); postGeo.dispose(); railGeo.dispose();
    if (fence) {
      this.myGeos.push(fence);
      const mesh = new THREE.Mesh(fence, mats.std({ color: 0x7a5230, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Hay bales + feed troughs: one merged mesh, darker foot, straw tones.
    const hay: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = PENS[i];
      hay.push(part(new THREE.BoxGeometry(1.4, 0.7, 0.8), CX + ox - 4, this.gy + 0.35, CZ + oz + 3.4, 0, 0.3, 0));
      hay.push(part(new THREE.BoxGeometry(1.1, 0.6, 0.7), CX + ox + 4.2, this.gy + 0.3, CZ + oz - 3.2, 0, -0.2, 0));
      hay.push(part(new THREE.BoxGeometry(2.6, 0.45, 0.7), CX + ox, this.gy + 0.22, CZ + oz + 3.9, 0, 0, 0));
    }
    const hayGeo = mergeGeometries(hay, false);
    hay.forEach((g) => g.dispose());
    if (hayGeo) {
      this.myGeos.push(hayGeo);
      const mesh = new THREE.Mesh(hayGeo, mats.std({ color: 0xc9a44a, roughness: 1 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private makeGoats() {
    for (let pen = 0; pen < 4; pen++) {
      for (let k = 0; k < 2; k++) {
        const i = pen * 2 + k;
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man'], null, 0.55);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
        const x = CX + PENS[pen][0] + (k ? 3 : -3), z = CZ + PENS[pen][1] + (k ? 2 : -2);
        m.object.position.set(x, this.gy, z);
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        this.group.add(m.object);
        this.goats.push({ m, pen, x, z, yaw: 0, speed: 0, state: 'calm', wx: x, wz: z, pause: 1 + k, eatT: 0, eatCd: 12 + i * 2.3, tx: x, tz: z, noTarget: 0, boltT: 0, lastLoco: -1, phase: i * 1.7 });
      }
    }
  }

  private resetGoats() {
    for (const g of this.goats) {
      const x = CX + PENS[g.pen][0] + (g.x > CX + PENS[g.pen][0] ? 3 : -3);
      g.x = x; g.z = CZ + PENS[g.pen][1] + (g.pen % 2 ? 2 : -2);
      g.wx = g.x; g.wz = g.z; g.tx = g.x; g.tz = g.z;
      g.yaw = 0; g.speed = 0; g.state = 'calm'; g.eatT = 0; g.eatCd = 12 + Math.random() * 8; g.pause = 0.5; g.noTarget = 0; g.boltT = 0; g.lastLoco = -1;
      g.m.object.position.set(g.x, this.gy, g.z);
    }
    this.penDone = [false, false, false, false];
    this.penShout = [-1, -1, -1, -1];
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, _c.setHex(0xffd23f));
  }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('GOAT STAMPEDE CLOSED', 'Open 09:00 to 17:00'); return; }
    if (!charge(this.game, PAY.petty, 'goat stampede entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.resetGoats();
    this.active = true; this.timeLeft = RUN_TIME; this.shoutCd = 0; this.chainCount = 0; this.chainAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'goat-stampede-chain', text: 'Shout and watch the herd chain pen to pen' });
    this.game.hud.toast('GOAT STAMPEDE', 'Shout - fright jumps goat to goat');
  }

  stop() { if (this.active) this.endRun(false, true); }

  private endRun(ok: boolean, quiet = false) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    for (const g of this.goats) if (g.state === 'fright' || g.state === 'bolt') g.state = 'calm';
    if (ok) {
      let oneShout = true;
      for (const s of this.penShout) if (s !== this.penShout[0] || s < 0) oneShout = false;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'goat stampede chain' });
      if (oneShout) this.game.bus.emit('cash', { amount: PAY.score, reason: 'one-shout stampede' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'goat-stampede-chain' });
      this.game.hud.toast(oneShout ? 'ONE SHOUT!' : 'ALL PENS CLEARED', `+${PAY.job}${oneShout ? ` + ${PAY.score}` : ''} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, this.gy + 1, CZ) });
    } else {
      if (!quiet) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'goat-stampede-chain' });
        this.game.hud.toast('TIME UP', `${this.pensDone()} of 4 pens cleared`);
      }
    }
  }

  private shout() {
    if (!this.active || this.shoutCd > 0) return;
    this.shoutCd = 2.5; this.shoutId++; this.chainCount = 0;
    const p = this.game.player.position;
    let best: Goat | null = null, bd = 24 * 24;
    for (const g of this.goats) {
      if (g.state !== 'calm') continue;
      const d = (g.x - p.x) ** 2 + (g.z - p.z) ** 2;
      if (d < bd) { bd = d; best = g; }
    }
    if (!best) { this.game.hud.toast('NO GOAT IN EARSHOT', 'Shout nearer a pen'); this.shoutCd = 0.8; return; }
    best.state = 'fright'; best.noTarget = 0; best.eatT = 0; best.pause = 0;
    this.game.hud.toast('SHOUT!', 'The fright jumps goat to goat');
    (this.game as any).pedestrians?.scare?.(_v.set(p.x, this.gy + 1, p.z), 25);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(best.x, this.gy + 1, best.z) });
  }

  private bolt(g: Goat) {
    g.state = 'bolt'; g.boltT = 0;
    g.tx = CX + PENS[g.pen][0]; g.tz = CZ + PENS[g.pen][1] + 15;
    const dx = CX - g.tx, dz = CZ - g.tz, d = Math.hypot(dx, dz);
    if (d > 34) { g.tx = CX + dx / d * 34; g.tz = CZ + dz / d * 34; }
  }

  private stepChain() {
    // 5 Hz: frightened goats charge the nearest calm goat; on contact the
    // fright spreads and the charger bolts out of its pen.
    for (const g of this.goats) {
      if (g.state !== 'fright') continue;
      let best: Goat | null = null, bd = 1e9;
      for (const o of this.goats) {
        if (o === g || o.state !== 'calm') continue;
        const d = (o.x - g.x) ** 2 + (o.z - g.z) ** 2;
        if (d < bd) { bd = d; best = o; }
      }
      if (!best) { g.noTarget += 0.2; if (g.noTarget > 1) this.bolt(g); continue; }
      g.noTarget = 0;
      if (bd < 3.4 * 3.4) {
        if (best.eatT > 0) {
          const lost = takeUpTo(this.game, PAY.petty, 'goat stopped to eat');
          this.game.hud.toast('IT IS EATING!', lost ? `Chain broken --${lost} dollars` : 'Chain broken');
          this.bolt(g);
        } else {
          best.state = 'fright'; best.noTarget = 0; best.eatT = 0; best.pause = 0;
          this.chainCount++;
          this.bolt(g);
        }
      }
    }
  }

  private stepGoat(g: Goat, d: number, t: number) {
    let vx = 0, vz = 0, wantSpeed = 0;
    if (g.state === 'fright') {
      let best: Goat | null = null, bd = 1e9;
      for (const o of this.goats) {
        if (o === g || o.state !== 'calm') continue;
        const dd = (o.x - g.x) ** 2 + (o.z - g.z) ** 2;
        if (dd < bd) { bd = dd; best = o; }
      }
      if (best) { vx = best.x - g.x; vz = best.z - g.z; }
      else { vx = Math.sin(t * 2 + g.phase) * 2; vz = Math.cos(t * 1.7 + g.phase) * 2; }
      wantSpeed = 6.2;
    } else if (g.state === 'bolt') {
      vx = g.tx - g.x; vz = g.tz - g.z;
      wantSpeed = 5.4;
      g.boltT += d;
      if (Math.hypot(vx, vz) < 1.6 || g.boltT > 4.5) {
        g.state = 'cleared'; g.speed = 0;
        let penClear = true;
        for (const o of this.goats) if (o.pen === g.pen && o.state !== 'cleared') penClear = false;
        if (penClear && !this.penDone[g.pen]) {
          this.penDone[g.pen] = true; this.penShout[g.pen] = this.shoutId;
          this.rings.setColorAt(g.pen, _c.setHex(0x3cdc5a));
          this.game.hud.toast(`PEN ${g.pen + 1} CLEARED!`, `${this.pensDone()} of 4 pens - chain x${this.chainCount}`);
        }
      }
    } else if (g.state === 'cleared') {
      g.pause -= d;
      if (g.pause <= 0) { g.wx = g.x + (Math.random() - 0.5) * 6; g.wz = g.z + (Math.random() - 0.5) * 6; g.pause = 2 + Math.random() * 2; }
      const dd = Math.hypot(g.wx - g.x, g.wz - g.z);
      if (dd > 0.8) { vx = g.wx - g.x; vz = g.wz - g.z; wantSpeed = 0.8; }
    } else {
      // calm: graze inside the home pen
      if (this.active) { g.eatCd -= d; if (g.eatCd <= 0 && g.eatT <= 0) { g.eatT = 3; g.eatCd = 14 + Math.random() * 10; } }
      if (g.eatT > 0) g.eatT -= d;
      else {
        g.pause -= d;
        if (g.pause <= 0) {
          g.wx = CX + PENS[g.pen][0] + (Math.random() - 0.5) * (PEN_W - 3);
          g.wz = CZ + PENS[g.pen][1] + (Math.random() - 0.5) * (PEN_D - 3);
          g.pause = 1.5 + Math.random() * 2.5;
        }
        const dd = Math.hypot(g.wx - g.x, g.wz - g.z);
        if (dd > 0.8) { vx = g.wx - g.x; vz = g.wz - g.z; wantSpeed = 0.9; }
      }
    }
    const sp = Math.hypot(vx, vz);
    g.speed = sp > 0.05 ? wantSpeed : 0;
    if (sp > 0.05) {
      g.x += (vx / sp) * g.speed * d; g.z += (vz / sp) * g.speed * d;
      g.yaw += wrap(Math.atan2(vx, vz) - g.yaw) * Math.min(1, d * 6);
    }
    g.m.object.position.set(g.x, this.gy, g.z);
    g.m.object.rotation.y = g.yaw;
    const loco = g.speed < 0.2 ? -1 : Math.round(g.speed);
    if (loco !== g.lastLoco) { g.lastLoco = loco; if (loco < 0) g.m.play('idle', 0.15); else g.m.locomote(g.speed); }
    else if (g.speed >= 0.2) g.m.locomote(g.speed);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.frameBlipAndOffer();
    if (this.shoutCd > 0) this.shoutCd -= d;
    if (Math.abs(cam.x - CX) < 130 && Math.abs(cam.z - CZ) < 130) {
      if (!this.herd?.ready) for (const g of this.goats) g.m.update(d);
      for (const g of this.goats) this.stepGoat(g, d, this.game.time);
    }
    if (!this.active) return;
    this.chainAcc += d;
    if (this.chainAcc >= 0.2) { this.chainAcc = 0; this.chainT += 0.2; this.stepChain(); }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.pensDone() >= 4) { this.endRun(true); return; }
    const sec = Math.ceil(this.timeLeft);
    if (this.chainCount > 0) this.setHud(`Stampede chain x${this.chainCount} - ${this.pensDone()}/4 pens - ${sec}s left`);
    else this.setHud(`Shout to start the herd - ${this.pensDone()}/4 pens - ${sec}s left`);
  }

  private frameBlipAndOffer() {
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if (this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 40 * 40 && this.shoutCd <= 0) {
        (this.game as any).interact?.offer({
          id: 'goat-stampede-shout', x: p.x, y: this.gy + 1, z: p.z, r: 6, priority: 4, hold: 0.8,
          label: 'SHOUT! Frighten a goat',
          act: () => this.shout(),
        });
      }
      return;
    }
    const sx = CX - 18, sz = CZ - 18;
    if ((p.x - sx) ** 2 + (p.z - sz) ** 2 > 36 || !this.open()) return;
    (this.game as any).interact?.offer({
      id: 'goat-stampede-start', x: sx, y: this.gy + 1, z: sz, r: 4, priority: 3,
      label: `Start a stampede - ${PAY.petty} dollars entry`,
      act: () => this.startRun(),
    });
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, goats: this.goats.length, pens: this.pensDone(), chain: this.chainCount, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.rings?.dispose();
    this.hud?.remove();
    delete (this.game as any).goatStampedeChain;
  }
}
