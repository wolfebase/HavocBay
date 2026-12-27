/**
 * S305 — The Havoc Bay Heatwave. Every 5th in-game day at 11:00 (or start())
 * a brutal heatwave sweeps the avenue: 3000 drifting dust motes, shade tents
 * and parasols at 8 plaza spots, 24 peds seeking shade and queueing at 4
 * fountains, and hydrant spray arcs cooling z = 0. Press E at a fountain for
 * a 5-minute water-cart shift (hold E at 6 marked overheated peds in order);
 * press E at a tent for a 5-dollar cold drink. Full sun for 90 s overheats
 * the player until shade or a drink. game.heatwave
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { inst, type InstBatch } from '../render/SharedInst';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const DURATION = 5 * 3600; // 5 real hours
const SHIFT_TIME = 300;
const SUN_LIMIT = 90;
const DRINK_CD = 30;
// 8 shade spots on the south sidewalk of the avenue (z = 0): 4 fountains, 4 tents.
const SPOTS: { x: number; z: number; fountain: boolean }[] = [
  { x: -287, z: 13.5, fountain: false }, { x: -205, z: 13.5, fountain: false },
  { x: -123, z: 13.5, fountain: true }, { x: -41, z: 13.5, fountain: true },
  { x: 41, z: 13.5, fountain: true }, { x: 123, z: 13.5, fountain: true },
  { x: 205, z: 13.5, fountain: false }, { x: 287, z: 13.5, fountain: false },
];
const HYDRANTS = [-164, -82, 0, 82, 164];
const TARGET_PEDS = [0, 6, 12, 18, 3, 9]; // overheated peds, served in order
const DUST_N = 3000;
const SPRAY_N = 900;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class Heatwave implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private dust!: THREE.Points;
  private dustPos = new Float32Array(DUST_N * 3);
  private dustSpeed = new Float32Array(DUST_N);
  private spray!: THREE.Points;
  private sprayPos = new Float32Array(SPRAY_N * 3);
  private sprayVel = new Float32Array(SPRAY_N * 3);
  private sprayLife = new Float32Array(SPRAY_N);
  private sprayCursor = 0;
  private peds!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private pedBase: { x: number; z: number; phase: number }[] = [];
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = '';
  private lastHud = '';
  private active = false;
  private remain = 0;
  private day = 0;
  private prevTod = -1;
  private firedDay = -1;
  private drinkCd = 0;
  private sunT = 0;
  private drainT = 0;
  private overheated = false;
  private shift = 0; // 0 = idle, else seconds left
  private served = 0;
  private holdT = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).heatwave = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(60,20,0,.8);border:2px solid #ffb03a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildPeds();
    this.buildDust();
    this.buildSpray();
    this.group.visible = false;
    this.peds.visible = false;
    this.rings.visible = false;
    game.gfx.scene.add(this.group);
    this.resetDust();
  }

  debug() {
    const p = this.game.player.position;
    let shaded = false;
    for (const s of SPOTS) if (Math.hypot(p.x - s.x, p.z - s.z) < 4.5) { shaded = true; break; }
    return { active: this.active, visible: this.group.visible, overheated: this.overheated, shaded, shift: this.shift > 0, served: this.served, dust: this.active ? DUST_N : 0, remain: Math.round(this.remain) };
  }

  /** Force a heatwave (cheat / on-air demo). */
  start() {
    if (!this.active) {
      this.active = true; this.remain = DURATION; this.firedDay = this.day;
      this.overheated = false; this.sunT = 0;
      this.game.bus.emit('toast', { big: 'HEATWAVE!', small: 'Dust, shade tents and fountains along the avenue — stay out of the sun' });
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    SPOTS.forEach((s, i) => {
      const stripe = [0xff5a3c, 0xffffff, 0x27a8ff, 0xffffff, 0xffc93c, 0xffffff, 0x35d07f, 0xffffff][i * 2 % 8];
      if (s.fountain) {
        // Water fountain: basin, rim, spout, water disc, parasol behind it.
        parts.push(part(new THREE.CylinderGeometry(1.5, 1.7, 0.7, 12), s.x, 0.35, s.z, 0, 0, 0, 0x9fb4c4));
        parts.push(part(new THREE.CylinderGeometry(1.55, 1.55, 0.12, 12), s.x, 0.72, s.z, 0, 0, 0, 0x6f879c));
        parts.push(part(new THREE.CylinderGeometry(0.14, 0.2, 0.9, 8), s.x, 1.1, s.z, 0, 0, 0, 0x8b99a8));
        parts.push(part(new THREE.CylinderGeometry(0.32, 0.22, 0.5, 8), s.x, 1.7, s.z, 0, 0, 0, 0xb8c6d4));
        parts.push(part(new THREE.CylinderGeometry(1.25, 1.25, 0.06, 12), s.x, 0.74, s.z, 0, 0, 0, 0x7fd4ff));
        parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), s.x, 1.3, s.z + 1.6, 0, 0, 0, 0x6b4a2a));
        parts.push(part(new THREE.ConeGeometry(2.1, 0.8, 10), s.x, 2.9, s.z + 1.6, 0, 0, 0, stripe));
      } else {
        // Shade tent: counter, 4 poles, striped canopy, drink cooler.
        parts.push(part(new THREE.BoxGeometry(4.6, 0.9, 2.2), s.x, 0.45, s.z, 0, 0, 0, 0xd8d2c4));
        parts.push(part(new THREE.BoxGeometry(4.9, 0.16, 2.5), s.x, 1.0, s.z, 0, 0, 0, 0x8a7a5a));
        for (const px of [-2.2, 2.2]) for (const pz of [-1.0, 1.0])
          parts.push(part(new THREE.BoxGeometry(0.14, 2.5, 0.14), s.x + px, 1.25, s.z + pz, 0, 0, 0, 0x5a4030));
        parts.push(part(new THREE.BoxGeometry(5.4, 0.14, 3.0), s.x, 2.6, s.z, 0, 0, 0, stripe));
        parts.push(part(new THREE.BoxGeometry(5.0, 0.14, 2.7), s.x, 2.72, s.z, 0, 0, 0, 0xffffff));
        parts.push(part(new THREE.BoxGeometry(0.7, 0.7, 0.7), s.x - 1.2, 1.45, s.z + 0.5, 0, 0, 0, 0x2fa8d8));
        parts.push(part(new THREE.CylinderGeometry(0.5, 0.5, 0.15, 10), s.x + 1.2, 1.15, s.z, 0, 0, 0, 0xffd76a));
      }
    });
    // Hydrants along the avenue kerb that spray cooling arcs.
    for (const hx of HYDRANTS) {
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.28, 0.9, 8), hx, 0.45, 11, 0, 0, 0, 0xc8322a));
      parts.push(part(new THREE.SphereGeometry(0.22, 8, 6), hx, 0.95, 11, 0, 0, 0, 0xe0442e));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.18, 0.18), hx, 0.7, 10.7, 0, 0, 0, 0x8a1f1f));
    }
    this.group.add(new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, emissive: 0x201408, emissiveIntensity: 0.4 })));
  }

  private pedGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CapsuleGeometry(0.26, 0.55, 4, 8), 0, 1.05, 0, 0, 0, 0, 0xd8543a));
    parts.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.72, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.06, 10), 0, 1.85, 0, 0, 0, 0, 0xf2e6c8));
    parts.push(part(new THREE.BoxGeometry(0.2, 0.6, 0.2), 0, 0.35, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildPeds() {
    this.peds = new THREE.InstancedMesh(this.pedGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), 24);
    this.peds.name = 'heatwave-peds';
    this.peds.frustumCulled = false;
    this.peds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 24; i++) {
      const s = SPOTS[i % SPOTS.length];
      const ring = Math.floor(i / SPOTS.length);
      const ang = (i * 2.399963) % (Math.PI * 2);
      this.pedBase.push({ x: s.x + Math.cos(ang) * (1.6 + ring * 1.1), z: s.z + Math.sin(ang) * (1.4 + ring * 0.9), phase: i * 1.37 });
    }
    this.rings = inst.batch('hoop', TARGET_PEDS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    this.rings.name = 'heatwave-target-rings';
    this.group.add(this.peds);
    this.folk = dressPeople(this.peds, 'casual', { trial: true, owner: this.peds });
  }

  private buildDust() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.dustPos, 3));
    this.dust = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xe0c090, size: 0.55, sizeAttenuation: true, transparent: true, opacity: 0.38, depthWrite: false }));
    this.dust.name = 'heatwave-dust';
    this.dust.frustumCulled = false;
    this.group.add(this.dust);
  }

  private resetDust() {
    for (let i = 0; i < DUST_N; i++) {
      this.dustPos[i * 3] = (Math.random() - 0.5) * 140;
      this.dustPos[i * 3 + 1] = 0.5 + Math.random() * 18;
      this.dustPos[i * 3 + 2] = (Math.random() - 0.5) * 140;
      this.dustSpeed[i] = 3 + Math.random() * 3;
    }
  }

  private buildSpray() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.sprayPos, 3));
    for (let i = 0; i < SPRAY_N; i++) { this.sprayLife[i] = -1; this.sprayPos[i * 3 + 1] = -10; }
    this.spray = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xbfe8ff, size: 0.35, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false }));
    this.spray.name = 'heatwave-spray';
    this.spray.frustumCulled = false;
    this.group.add(this.spray);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    if (text === this.lastHud) return;
    this.lastHud = text;
    this.hud.textContent = text;
    this.hud.style.opacity = text ? '1' : '0';
  }

  private nearestSpot(p: THREE.Vector3): { s: (typeof SPOTS)[number]; d: number } {
    let best = SPOTS[0], bd = Infinity;
    for (const s of SPOTS) { const d = Math.hypot(p.x - s.x, p.z - s.z); if (d < bd) { bd = d; best = s; } }
    return { s: best, d: bd };
  }
  private inShade(p: THREE.Vector3): boolean { return this.nearestSpot(p).d < 4.5; }

  private startShift() {
    this.shift = SHIFT_TIME; this.served = 0; this.holdT = 0;
    this.game.bus.emit('toast', { big: 'WATER-CART SHIFT', small: `Visit ${TARGET_PEDS.length} overheated peds in order — hold E at each` });
    this.refreshRings();
  }
  private refreshRings() {
    for (let i = 0; i < TARGET_PEDS.length; i++) {
      this.tmpColor.set(i < this.served ? 0x35d07f : i === this.served ? 0xffd23c : 0xffffff);
      this.rings.setColorAt(i, this.tmpColor);
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }
  private endShift(pay: number, msg: string) {
    this.shift = 0; this.holdT = 0;
    this.rings.visible = false;
    this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Heatwave water-cart shift' });
    this.game.bus.emit('toast', { big: 'SHIFT OVER', small: msg + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateSpray(dt: number) {
    const pp = this.game.player.position;
    // Spawn from the hydrant nearest the player, cycling.
    let best = 0, bd = Infinity;
    for (let i = 0; i < HYDRANTS.length; i++) { const d = Math.abs(pp.x - HYDRANTS[i]); if (d < bd) { bd = d; best = i; } }
    if (bd < 220) {
      const spawn = Math.min(3, 1 + Math.floor(dt * 60 / 10));
      for (let k = 0; k < spawn; k++) {
        const i = this.sprayCursor; this.sprayCursor = (this.sprayCursor + 1) % SPRAY_N;
        this.sprayPos[i * 3] = HYDRANTS[best]; this.sprayPos[i * 3 + 1] = 1.1; this.sprayPos[i * 3 + 2] = 10.7;
        this.sprayVel[i * 3] = (Math.random() - 0.5) * 2.2 + (HYDRANTS[best] < pp.x ? 1 : -1) * 1.5;
        this.sprayVel[i * 3 + 1] = 6.5 + Math.random() * 2.5;
        this.sprayVel[i * 3 + 2] = -4.5 - Math.random() * 2.5; // arc back over the avenue
        this.sprayLife[i] = 1.6 + Math.random() * 0.6;
      }
    }
    for (let i = 0; i < SPRAY_N; i++) {
      if (this.sprayLife[i] < 0) continue;
      this.sprayLife[i] -= dt;
      if (this.sprayLife[i] <= 0) { this.sprayPos[i * 3 + 1] = -10; continue; }
      this.sprayVel[i * 3 + 1] -= 12 * dt;
      this.sprayPos[i * 3] += this.sprayVel[i * 3] * dt;
      this.sprayPos[i * 3 + 1] += this.sprayVel[i * 3 + 1] * dt;
      this.sprayPos[i * 3 + 2] += this.sprayVel[i * 3 + 2] * dt;
      if (this.sprayPos[i * 3 + 1] < 0.1) { this.sprayPos[i * 3 + 1] = 0.1; this.sprayLife[i] = -1; }
    }
    (this.spray.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player, pp = p.position;
    const tod = g.gfx.timeOfDay;
    // Schedule: every 5th in-game day at 11:00.
    if (tod < this.prevTod && this.prevTod >= 0) this.day++;
    if (this.prevTod >= 0 && this.prevTod < 11 && tod >= 11 && this.day % 5 === 0 && this.firedDay !== this.day) this.start();
    this.prevTod = tod;
    this.drinkCd = Math.max(0, this.drinkCd - dt);
    if (!this.active) { this.group.visible = false; this.setHint(''); this.setHud(''); return; }
    this.remain -= dt;
    if (this.remain <= 0) {
      this.active = false; this.group.visible = false; this.setHint(''); this.setHud('');
      if (this.shift > 0) this.endShift(0, 'Heatwave ended');
      g.bus.emit('toast', { big: 'HEATWAVE OVER', small: 'The dust settles over Havoc Bay' });
      return;
    }
    const near = this.nearestSpot(pp).d <= 600;
    if (this.group.visible !== near) {
      this.group.visible = near;
      if (!near) { this.setHint(''); this.peds.visible = false; this.rings.visible = false; }
    }
    if (!near) return;
    this.peds.visible = true;
    // Dust follows the player.
    this.dust.position.set(pp.x, 0, pp.z);
    for (let i = 0; i < DUST_N; i++) {
      this.dustPos[i * 3] += this.dustSpeed[i] * dt;
      this.dustPos[i * 3 + 2] += this.dustSpeed[i] * 0.35 * dt;
      this.dustPos[i * 3 + 1] += Math.sin(g.time * 0.7 + i * 0.31) * dt * 0.4;
      if (this.dustPos[i * 3] > 70) this.dustPos[i * 3] -= 140;
      if (this.dustPos[i * 3 + 2] > 70) this.dustPos[i * 3 + 2] -= 140;
      if (this.dustPos[i * 3 + 1] < 0.4) this.dustPos[i * 3 + 1] = 0.4;
      if (this.dustPos[i * 3 + 1] > 19) this.dustPos[i * 3 + 1] = 19;
    }
    (this.dust.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.updateSpray(dt);
    // Peds bob under their parasols / tents.
    for (let i = 0; i < this.pedBase.length; i++) {
      const b = this.pedBase[i];
      this.pos.set(b.x, Math.sin(g.time * 2 + b.phase) * 0.04, b.z);
      this.euler.set(0, Math.sin(g.time * 0.5 + b.phase) * 0.3, 0);
      this.quat.setFromEuler(this.euler);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.peds.setMatrixAt(i, this.mat);
    }
    this.peds.instanceMatrix.needsUpdate = true;
    // Overheat: 90 s in full sun, then -1 HP every 5 s until shade or a drink.
    if (!p.vehicle && !g.dead && p.health > 0) {
      if (this.inShade(pp)) {
        if (this.overheated) { this.overheated = false; g.bus.emit('toast', { big: 'SHADE!', small: 'Cooling down — heatstroke fading' }); }
        this.sunT = 0; this.drainT = 0;
      } else {
        this.sunT += dt;
        if (this.sunT >= SUN_LIMIT && !this.overheated) { this.overheated = true; g.bus.emit('toast', { big: 'OVERHEATED!', small: 'Get to shade or grab a cold drink' }); }
        if (this.overheated) {
          this.drainT += dt;
          if (this.drainT >= 5) { this.drainT = 0; p.health = Math.max(1, p.health - 1); }
        }
      }
    }
    // Water-cart shift.
    if (this.shift > 0) {
      this.shift -= dt;
      if (this.shift <= 0) { this.endShift(0, 'Time up'); return; }
      const target = this.pedBase[TARGET_PEDS[this.served]];
      const d = Math.hypot(pp.x - target.x, pp.z - target.z);
      this.rings.visible = true;
      for (let i = 0; i < TARGET_PEDS.length; i++) {
        const b = this.pedBase[TARGET_PEDS[i]];
        const cur = i === this.served;
        const sc = cur ? 1 + Math.sin(g.time * 6) * 0.18 : 1;
        this.pos.set(b.x, 0.16, b.z);
        this.quat.identity(); this.euler.set(-Math.PI / 2, 0, 0); this.quat.setFromEuler(this.euler);
        this.scl.set(sc, sc, sc);
        this.mat.compose(this.pos, this.quat, this.scl);
        this.rings.setMatrixAt(i, this.mat);
      }
      this.rings.instanceMatrix.needsUpdate = true;
      if (d < 2.5 && !p.vehicle && g.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 2) {
          this.served++; this.holdT = 0; this.refreshRings();
          if (this.served >= TARGET_PEDS.length) {
            const pay = Math.round(150 + (this.shift / SHIFT_TIME) * 150);
            this.endShift(pay, `All ${TARGET_PEDS.length} peds cooled`);
            return;
          }
          g.bus.emit('toast', { big: `PED COOLED ${this.served}/${TARGET_PEDS.length}`, small: 'Next overheated ped is marked gold' });
        }
      } else this.holdT = 0;
      this.setHud(`WATER-CART ${this.served}/${TARGET_PEDS.length}  ·  ${Math.ceil(this.shift)} s left\n${d < 2.5 ? `Hold E — cooling ${Math.round(this.holdT * 100)}%` : 'Reach the gold-ringed ped'}`);
      g.frameBlips.push({ x: target.x, z: target.z, color: '#ffd23c', size: 1.6 });
      return;
    }
    this.rings.visible = false;
    if (p.vehicle || g.dead) { this.setHint(''); return; }
    const nearSpot = this.nearestSpot(pp);
    if (nearSpot.d < 3.2 && nearSpot.s.fountain) {
      this.setHint('E — Water-cart shift (5 min, 6 peds)');
      if (g.input.pressed('KeyE')) { g.input.consume('KeyE'); this.startShift(); }
    } else if (nearSpot.d < 3.2) {
      if (this.drinkCd > 0) this.setHint(`Cold drink — cooling off (${Math.ceil(this.drinkCd)} s)`);
      else if (p.cash < 5) this.setHint('Cold drink — 5 dollars (need more cash)');
      else this.setHint('E — Cold drink, 5 dollars (+20 HP)');
      if (this.drinkCd <= 0 && p.cash >= 5 && g.input.pressed('KeyE')) {
        g.input.consume('KeyE');
        charge(g, 5, 'cold drink');
        p.health = Math.min(100, p.health + 20);
        this.overheated = false; this.sunT = 0; this.drinkCd = DRINK_CD;
        g.bus.emit('toast', { big: 'COLD DRINK', small: 'Ice cold — +20 HP, heatstroke cleared' });
      }
    } else if (this.overheated) this.setHint('OVERHEATED — find shade or a drink');
    else if (this.sunT > 30) this.setHint(`Sun exposure ${Math.round(this.sunT)} / 90 s`);
    else this.setHint('');
    if (this.overheated) g.frameBlips.push({ x: pp.x, z: pp.z, color: '#ff6a2a', size: 1.4 });
  }
}
