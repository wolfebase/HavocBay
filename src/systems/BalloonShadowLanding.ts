/**
 * S2075 / S2455 - Balloon Shadow Landing. Land the shadow, not the balloon.
 * On a country field east of the city (anchor 1560,100), 10:00-17:00, on foot.
 * Steer the basket (WASD, or a rotating tap-nudge on phones). Normally the
 * shadow sits under the balloon, but wind gusts push the shadow up to 12 m
 * away from the balloon's ground position (flag at the stall shows the gust
 * direction). Only the shadow scores: parking the balloon over a ring while
 * its shadow is drifted off banks nothing. Land the shadow on 4 moving rings
 * in 5 minutes; each ring banks at once (PAY.petty, PAY.job, PAY.job,
 * PAY.score). An overshoot or a gust costs 10 s off the clock.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1560, CZ = 100;
const STALL_X = 1572, STALL_Z = 100; // 14 m east of the country track at x=1558
const FLAG_X = 1568, FLAG_Z = 104; // wind flag beside the stall, off the track
const NEAR = 300, FLIGHT_S = 300, RING_R = 3, HIT_R = 2.6, ALT = 26;
const DRIFT_MAX = 12, CATCH_R = 12; // gust drift cap (m) and ring-pulse reach (m)
const REWARDS = [PAY.petty, PAY.job, PAY.job, PAY.score] as const;
const HOMES: { x: number; z: number; phase: number; speed: number }[] = [
  { x: 1532, z: 68, phase: 0, speed: 0.14 },
  { x: 1592, z: 62, phase: 1.7, speed: 0.11 },
  { x: 1522, z: 136, phase: 3.1, speed: 0.13 },
  { x: 1602, z: 138, phase: 4.6, speed: 0.12 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _sv = new THREE.Vector3();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { const n = g.index ? g.toNonIndexed() : g; return n; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, c = new THREE.Color(hex), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function stripe(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, a = new Float32Array(p.count * 3);
  const cols = [0xff5a2a, 0xffffff, 0x26c6d9, 0xffd23f, 0x2fa84f, 0xff3b6a];
  for (let i = 0; i < p.count; i++) {
    const ang = Math.atan2(p.getX(i), p.getZ(i)) * 3 / Math.PI;
    const c = new THREE.Color(cols[Math.abs(Math.floor(ang)) % cols.length]);
    a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}

export class BalloonShadowLanding implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private balloon!: THREE.Mesh;
  private balloonGeo!: THREE.BufferGeometry;
  private startRing: InstHandle | null = null;
  private shadow: InstHandle | null = null;
  private rings!: InstBatch;
  private beacon: InstHandle | null = null;
  private flagCloth: InstHandle | null = null;
  private flagPole: InstHandle | null = null;
  private lastFlagA = NaN; private lastFlagGust = false;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gy = 0;
  private bgx = STALL_X; private bgz = STALL_Z; // balloon ground position (under the basket)
  private sx = STALL_X; private sz = STALL_Z; // shadow ground position = balloon + gust drift
  private driftX = 0; private driftZ = 0; // shadow offset from the balloon, capped at DRIFT_MAX
  private gustDx = 1; private gustDz = 0; // direction of the current gust
  private bx = 0; private bz = 0; // basket velocity (player-driven)
  private timeLeft = FLIGHT_S; private runT = 0; private hit = 0; private banked = 0;
  private ringX = new Float32Array(4); private ringZ = new Float32Array(4);
  private checkAcc = 0; private prevDist = 999; private overCd = 0; private gustNext = 18; private gustT = 0; private gustPen = false;
  private windA = 0.7; private windS = 3.5; private sway = 0;
  private nudgeCycle = 0; private nudgeT = 0;

  constructor(private game: Game) {
    (game as any).balloonShadowLanding = this;
    try { const y = game.city.heightAt(STALL_X, STALL_Z); if (Number.isFinite(y)) this.gy = y; } catch { /* flat */ }
    this.group.name = 'balloon-shadow-landing';
    this.group.userData.noCull = true;
    this.build();
    this.startRing = inst.add('ring', { x: STALL_X, y: this.gy + 0.08, z: STALL_Z, scale: 4, color: 0xffd23f, owner: this.group });
    this.shadow = inst.add('shadow', { x: this.sx, y: this.gy + 0.06, z: this.sz, scale: RING_R, color: 0x101418, owner: this.group });
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R) });
    this.placeRings(0);
    // Tall beacon over the stall so the show camera finds something from any angle.
    this.beacon = inst.add('beam', { x: STALL_X, y: this.gy + 1, z: STALL_Z, sx: 0.8, sy: 34, sz: 0.8, color: 0xff8c1a, owner: this.group });
    // Wind flag: pole is static, cloth (SharedInst box) swings with the wind / gust direction.
    this.flagPole = inst.add('pole', { x: FLAG_X, y: this.gy, z: FLAG_Z, sx: 0.12, sy: 5, sz: 0.12, color: 0x6b4a2e, owner: this.group });
    this.flagCloth = inst.add('box', { x: FLAG_X + 1, y: this.gy + 4.4, z: FLAG_Z, sx: 1.9, sy: 0.9, sz: 0.08, color: 0xffd23f, owner: this.group });
    this.game.gfx.scene.add(this.group);
    const hud = document.createElement('div');
    hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(hud);
    this.hud = hud;
    this.registerPhone();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 17; }
  busy(): boolean { return this.active; }

  private build() {
    const stall = props.add(this.group, 'stall', { x: STALL_X, y: this.gy, z: STALL_Z, rotY: -Math.PI / 2, text: 'SHADOW LANDING', color: 0xff8c1a });
    stall.userData.hero = true; stall.userData.noBatch = true;
    props.add(this.group, 'neon', { x: STALL_X, y: this.gy + 4.2, z: STALL_Z - 4.5, rotY: -Math.PI / 2, text: 'SHADOW', color: 0xff8c1a });
    props.add(this.group, 'lamp', { x: STALL_X - 6, y: this.gy, z: STALL_Z + 3 });
    props.add(this.group, 'lamp', { x: STALL_X + 4, y: this.gy, z: STALL_Z - 8, rotY: 0.4 });
    props.add(this.group, 'crates', { x: STALL_X + 4, y: this.gy, z: STALL_Z + 6, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: STALL_X - 9, y: this.gy, z: STALL_Z - 5, rotY: 0.2 });
    props.add(this.group, 'cones', { x: STALL_X - 3, y: this.gy, z: STALL_Z + 9, rotY: Math.PI / 2 });
    // One merged balloon mesh: striped envelope + ropes + basket, vertex colours.
    const parts: THREE.BufferGeometry[] = [];
    const env = flat(new THREE.SphereGeometry(3.2, 20, 14)); env.scale(1, 1.18, 1); env.translate(0, 3.6, 0); parts.push(stripe(env));
    const rope = (x: number, z: number) => {
      const g = flat(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 5));
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-x * 0.25, 1, -z * 0.25).normalize());
      g.applyQuaternion(q); g.translate(x * 0.88, 1.2, z * 0.88); parts.push(tint(g, 0x5a4632));
    };
    rope(0.9, 0.9); rope(-0.9, 0.9); rope(0.9, -0.9); rope(-0.9, -0.9);
    const basket = flat(new THREE.BoxGeometry(1.3, 1.1, 1.3)); basket.translate(0, -0.55, 0); parts.push(tint(basket, 0x8a5a3a));
    const rim = flat(new THREE.BoxGeometry(1.45, 0.12, 1.45)); rim.translate(0, -0.05, 0); parts.push(tint(rim, 0x4a3520));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.balloonGeo = geo;
    this.balloon = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    this.balloon.castShadow = false;
    this.balloon.userData.hero = true;
    this.balloon.position.set(STALL_X, this.gy + 7, STALL_Z);
    this.group.add(this.balloon);
  }

  private placeRings(t: number) {
    for (let i = 0; i < 4; i++) {
      const h = HOMES[i], a = h.phase + t * h.speed;
      this.ringX[i] = h.x + Math.cos(a) * 17; this.ringZ[i] = h.z + Math.sin(a) * 13;
      // Current ring pulses only while the shadow is close enough to catch it.
      let f = 1;
      if (this.active && i === this.hit) {
        const d = Math.hypot(this.sx - this.ringX[i], this.sz - this.ringZ[i]);
        if (d < CATCH_R) f = 1 + 0.16 * Math.sin(this.sway * 7);
      }
      _m.compose(_v.set(this.ringX[i], this.ground(this.ringX[i], this.ringZ[i]) + 0.07, this.ringZ[i]), _q.identity(), _sv.set(f, f, f));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(i < this.hit ? 0x3cdc5a : i === this.hit && this.active ? 0xffd23f : 0x6fb7ff));
    }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'shadow-landing', name: 'SHADOW', glyph: 'S', bg: '#e07b1a',
      rows: () => [
        { t: 'Balloon Shadow Landing', s: this.active ? `Ring ${this.hit + 1} of 4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 10:00-17:00 - rings pay ${PAY.petty}/${PAY.job}/${PAY.score} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
        { t: 'Start a flight', s: this.active ? 'Already flying' : `Final ring ${PAY.score} dollars`, act: () => this.start() },
      ],
    });
  }

  private windSample() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) {
      const s = Math.hypot(w.x, w.z);
      if (s > 0.05) { this.windA = Math.atan2(w.z, w.x); this.windS = Math.min(7, Math.max(2, s * 1.6)); }
    } else {
      this.windA += 0.002; this.windS = 3.5 + Math.sin(this.game.time * 0.07) * 1.2;
    }
  }

  start() {
    if (this.disposed || this.active || !this.open() || this.game.dead || this.game.player?.vehicle) return;
    this.active = true; this.timeLeft = FLIGHT_S; this.runT = 0; this.hit = 0; this.banked = 0;
    this.bgx = STALL_X; this.bgz = STALL_Z; this.sx = STALL_X; this.sz = STALL_Z;
    this.driftX = 0; this.driftZ = 0; this.bx = 0; this.bz = 0;
    this.prevDist = 999; this.overCd = 0; this.gustNext = 6 + Math.random() * 6; this.gustT = 0; this.gustPen = false;
    this.windSample(); this.gustDx = Math.cos(this.windA); this.gustDz = Math.sin(this.windA);
    this.placeRings(this.runT);
    this.game.bus.emit('mission', { kind: 'start', id: 'balloon-shadow-landing', text: 'Land the shadow on 4 rings' });
    this.game.hud.toast('SHADOW LANDING', `WASD steers the basket - rings pay ${PAY.petty}/${PAY.job}/${PAY.score} dollars, shadow only`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() { if (this.active) this.finish(false, 'Flight called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.bx = 0; this.bz = 0;
    // Rings bank at once on landing (see checkRing), so finish only settles the flight.
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'balloon-shadow-landing' });
      this.game.hud.toast('ALL 4 RINGS LANDED', `banked ${this.banked} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'balloon-shadow-landing' });
      this.game.hud.toast('FLIGHT OVER', `${why} - ${this.hit}/4 rings${this.banked ? `, banked ${this.banked} dollars` : ''}`);
    }
    this.setHud(''); this.placeRings(this.runT);
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(this.sx, this.gy + ALT, this.sz) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private steer(dt: number) {
    const inp = this.game.input;
    const ax = typeof inp?.axis === 'function' ? inp.axis('KeyA', 'KeyD') : 0;
    const az = typeof inp?.axis === 'function' ? inp.axis('KeyS', 'KeyW') : 0; // W = north (-z)
    const MAXV = 7, ACC = 9;
    if (ax !== 0) this.bx += Math.sign(ax) * ACC * dt * (Math.sign(ax) === Math.sign(this.bx) || this.bx === 0 ? 1 : 2);
    else this.bx *= Math.max(0, 1 - 1.6 * dt); // brake: basket settles
    if (az !== 0) this.bz += Math.sign(az) * ACC * dt * (Math.sign(az) === Math.sign(this.bz) || this.bz === 0 ? 1 : 2);
    else this.bz *= Math.max(0, 1 - 1.6 * dt);
    this.bx = Math.max(-MAXV, Math.min(MAXV, this.bx));
    this.bz = Math.max(-MAXV, Math.min(MAXV, this.bz));
  }

  private nudge(dx: number, dz: number) {
    if (!this.active) return;
    this.bx = Math.max(-8, Math.min(8, this.bx + dx * 4.5));
    this.bz = Math.max(-8, Math.min(8, this.bz + dz * 4.5));
  }

  private checkRing() {
    if (!this.active || this.hit >= 4) return;
    // Shadow only: the balloon's ground position (bgx,bgz) never scores, so
    // parking the balloon on a ring while a gust has drifted the shadow off banks nothing.
    const dx = this.sx - this.ringX[this.hit], dz = this.sz - this.ringZ[this.hit];
    const d = Math.hypot(dx, dz);
    if (d < HIT_R) {
      const reward = REWARDS[this.hit]; this.hit++; this.banked += reward;
      this.prevDist = 999; this.overCd = 3;
      this.game.bus.emit('cash', { amount: reward, reason: 'shadow ring landed' });
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      this.game.hud.toast(`RING ${this.hit}/4 LANDED`, `+${reward} dollars${this.hit < 4 ? ' - next ring is gold' : ' - balloon coming home'}`);
      if (this.hit >= 4) this.finish(true, 'All rings landed');
      else this.placeRings(this.runT);
      return;
    }
    // Overshoot: came close, then drifted away past the ring.
    this.overCd -= 0.1;
    if (this.prevDist < 4.5 && d > 6 && d > this.prevDist && this.overCd <= 0) {
      this.overCd = 6; this.timeLeft -= 10;
      this.game.hud.toast('OVERSHOT', '-10 s - brake the basket before the ring');
    }
    this.prevDist = d;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.active && camFar) { this.group.visible = true; this.setHud(''); return; }
    this.group.visible = true;
    this.sway += d;
    if (this.active) {
      this.runT += d; this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); }
      else {
        this.windSample();
        // Gusts: stronger wind for 3 s, -10 s once per gust.
        this.gustNext -= d;
        if (this.gustNext <= 0 && this.gustT <= 0) {
          this.gustT = 3.5; this.gustPen = false; this.gustNext = 18 + Math.random() * 10;
          this.gustDx = Math.cos(this.windA); this.gustDz = Math.sin(this.windA); // flag swings this way
          this.game.hud.toast('GUST!', 'Shadow drifting from the balloon - chase the shadow, not the balloon');
        }
        if (this.gustT > 0) {
          this.gustT -= d;
          if (!this.gustPen) { this.gustPen = true; this.timeLeft -= 10; }
        }
        this.steer(d);
        const gustMul = this.gustT > 0 ? 2.1 : 1;
        const wx = Math.cos(this.windA) * this.windS * gustMul, wz = Math.sin(this.windA) * this.windS * gustMul;
        this.bgx += (this.bx + wx) * d; this.bgz += (this.bz + wz) * d;
        // Field bounds: bounce the balloon back inside.
        if (this.bgx < 1498) { this.bgx = 1498; this.bx = Math.abs(this.bx); }
        if (this.bgx > 1622) { this.bgx = 1622; this.bx = -Math.abs(this.bx); }
        if (this.bgz < 38) { this.bgz = 38; this.bz = Math.abs(this.bz); }
        if (this.bgz > 162) { this.bgz = 162; this.bz = -Math.abs(this.bz); }
        // Gust pushes the shadow away from the balloon (cap DRIFT_MAX); after the gust the shadow settles back under it.
        if (this.gustT > 0) {
          this.driftX += this.gustDx * 5.5 * d; this.driftZ += this.gustDz * 5.5 * d;
          const dl = Math.hypot(this.driftX, this.driftZ);
          if (dl > DRIFT_MAX) { this.driftX *= DRIFT_MAX / dl; this.driftZ *= DRIFT_MAX / dl; }
        } else if (this.driftX !== 0 || this.driftZ !== 0) {
          const dl = Math.hypot(this.driftX, this.driftZ), step = 3 * d;
          if (dl <= step) { this.driftX = 0; this.driftZ = 0; } else { this.driftX -= (this.driftX / dl) * step; this.driftZ -= (this.driftZ / dl) * step; }
        }
        this.sx = Math.max(1490, Math.min(1630, this.bgx + this.driftX));
        this.sz = Math.max(30, Math.min(170, this.bgz + this.driftZ));
        this.placeRings(this.runT);
        // Shadow check 10 Hz only.
        this.checkAcc += d;
        if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkRing(); }
        // Tap-nudge offer, rotating N/E/S/W every 2 s so phones can steer.
        this.nudgeT -= d; if (this.nudgeT <= 0) { this.nudgeT = 2; this.nudgeCycle = (this.nudgeCycle + 1) & 3; }
        const p = this.game.player;
        const inter = (this.game as any).interact;
        if (inter && p && !p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 200 * 200) {
          const dirs = [{ dx: 0, dz: -1, label: 'Nudge basket NORTH' }, { dx: 1, dz: 0, label: 'Nudge basket EAST' }, { dx: 0, dz: 1, label: 'Nudge basket SOUTH' }, { dx: -1, dz: 0, label: 'Nudge basket WEST' }][this.nudgeCycle];
          inter.offer({ id: 'balloon-shadow-nudge', x: p.position.x, y: 1, z: p.position.z, r: 6, priority: 9, label: dirs.label, act: () => this.nudge(dirs.dx, dirs.dz) });
        }
        const windTxt = this.windS >= 6 ? 'wind strong' : this.windS >= 4 ? 'wind pushing' : 'light wind';
        const balloonOn = Math.hypot(this.bgx - this.ringX[Math.min(this.hit, 3)], this.bgz - this.ringZ[Math.min(this.hit, 3)]) < HIT_R;
        const shadowOff = Math.hypot(this.driftX, this.driftZ) >= 3;
        this.setHud(`SHADOW ${this.hit}/4 - ${Math.ceil(this.timeLeft)}s left - ${windTxt}${this.gustT > 0 ? ' - GUST' : ''}${balloonOn && shadowOff ? ' - balloon over ring, shadow off!' : shadowOff ? ` - shadow ${Math.round(Math.hypot(this.driftX, this.driftZ))}m off` : ''}`);
        this.blip.x = this.ringX[Math.min(this.hit, 3)]; this.blip.z = this.ringZ[Math.min(this.hit, 3)];
        this.game.frameBlips.push(this.blip);
      }
    } else {
      // Idle preview: balloon sways gently over the stall, shadow under it, rings dim.
      this.bgx = STALL_X + Math.sin(this.sway * 0.3) * 3;
      this.bgz = STALL_Z + Math.cos(this.sway * 0.23) * 3;
      this.driftX = 0; this.driftZ = 0; this.sx = this.bgx; this.sz = this.bgz;
      this.placeRings(this.sway * 0.4);
      const p = this.game.player;
      const nearStall = p && (p.position.x - STALL_X) ** 2 + (p.position.z - STALL_Z) ** 2 < 36;
      if (nearStall && !p.vehicle && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (inter) inter.offer({ id: 'balloon-shadow-start', x: STALL_X, y: 1, z: STALL_Z, r: 6, priority: 5, label: this.open() ? `Start shadow landing - rings pay ${PAY.petty}/${PAY.job}/${PAY.score} dollars` : 'Shadow landing - opens 10:00', act: () => this.start() });
      }
      if (nearStall && !camFar) this.setHud(this.open() ? `SHADOW LANDING - land 4 shadows, ${PAY.petty}/${PAY.job}/${PAY.score} dollars` : 'SHADOW LANDING - opens 10:00');
      else this.setHud('');
    }
    // Balloon over its own ground position; the shadow sits driftX/driftZ away from it.
    this.balloon.position.set(this.bgx, this.ground(this.bgx, this.bgz) + (this.active ? ALT : 7) + Math.sin(this.sway * 0.8) * 0.8, this.bgz);
    this.balloon.rotation.z = Math.sin(this.windA) * 0.06 * this.windS * 0.15;
    this.balloon.rotation.x = -Math.cos(this.windA) * 0.06 * this.windS * 0.15;
    // Shadow ring pulses while it is within reach of the current target ring.
    let shadowScale = RING_R;
    if (this.active && this.hit < 4 && Math.hypot(this.sx - this.ringX[this.hit], this.sz - this.ringZ[this.hit]) < HIT_R + 2) shadowScale = RING_R * (1 + 0.12 * Math.sin(this.sway * 7));
    this.shadow?.set(this.sx, this.ground(this.sx, this.sz) + 0.06, this.sz, shadowScale);
    this.shadow?.setVisible(true);
    this.updateFlag();
  }

  private updateFlag() {
    if (!this.flagCloth) return;
    const gust = this.gustT > 0;
    const a = gust ? Math.atan2(this.gustDz, this.gustDx) : this.windA;
    if (Math.abs(a - this.lastFlagA) < 0.04 && gust === this.lastFlagGust) return;
    this.lastFlagA = a; this.lastFlagGust = gust;
    // Cloth streams away from the pole along the wind/gust direction; box x-axis -> wind.
    this.flagCloth.setTRS(FLAG_X + Math.cos(a) * 1.0, this.gy + 4.4, FLAG_Z + Math.sin(a) * 1.0, 1.9, 0.9, 0.08, -a);
    this.flagCloth.setColor(gust ? 0xff3b30 : 0xffd23f);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hit: this.hit, banked: this.banked,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      balloonX: +this.bgx.toFixed(1), balloonZ: +this.bgz.toFixed(1),
      shadowX: +this.sx.toFixed(1), shadowZ: +this.sz.toFixed(1),
      drift: +Math.hypot(this.driftX, this.driftZ).toFixed(1), driftX: +this.driftX.toFixed(1), driftZ: +this.driftZ.toFixed(1),
      catchable: this.active && this.hit < 4 && Math.hypot(this.sx - this.ringX[this.hit], this.sz - this.ringZ[this.hit]) < CATCH_R,
      wind: +this.windS.toFixed(1), open: this.open(), gust: this.gustT > 0,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.balloonGeo?.dispose();
    this.startRing?.remove(); this.startRing = null;
    this.shadow?.remove(); this.shadow = null;
    this.rings?.dispose();
    this.beacon?.remove(); this.beacon = null;
    this.flagCloth?.remove(); this.flagCloth = null;
    this.flagPole?.remove(); this.flagPole = null;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).balloonShadowLanding;
  }
}
