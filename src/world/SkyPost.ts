/**
 * S374 — The Sky Post Office. A 6 m postal balloon shuttles between the pier
 * post basket (262, 640) and Puerto Fortuna on a 12-minute
 * round trip at 25–35 m, dropping mail sacks over the city. Ground crew of
 * 4 plus a queue of 8 customers wait at the pier basket. Press E at the
 * basket (balloon dwelling) for a 10-dollar shift: you ride the basket and
 * the balloon diverts to 4 drop roofs read live from city.baseJumpRoofs,
 * where holding E for 2 s releases a sack. All 4 delivered pays 200–400
 * dollars. A postbox beside the basket sells a 5-dollar stamped postcard
 * (+10 HP, 10-minute hint blip). Daytime only (08:00–19:00).
 * 3 draws: one merged balloon/basket mesh, one InstancedMesh of sacks,
 * one InstancedMesh of people. No per-frame allocation.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { JETTY_LAND } from './FerryStops';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mergeGeos, tint } from './Materials';
import { mats } from '../render/Mats';

const PIER = { x: 262, z: 640 };
const JETTY = { x: JETTY_LAND.x, z: JETTY_LAND.z };
const START_H = 8, END_H = 19, LEG = 360; // 6 min per leg, 12 min round trip
const MAX_DIST = 600, SHIFT_COST = 10, POSTCARD_COST = 5;
const HOLD_TIME = 2, HOLD_WINDOW = 14, DIVERT_TIME = 18;
const FALLBACK_ROOFS: { name: string; x: number; z: number; roofY: number }[] = [
  { name: 'Meridian Spire', x: -41, z: -123, roofY: 120 },
  { name: 'Gemini Tower', x: -123, z: 41, roofY: 95 },
  { name: 'Lattice Tower', x: 41, z: -41, roofY: 85 },
  { name: 'Helix Tower', x: 123, z: -123, roofY: 75 },
];

interface Drop { name: string; x: number; z: number; roofY: number; delivered: boolean; }

export class SkyPost implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private balloon!: THREE.Mesh;
  private sacks!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private drops: Drop[] = [];
  private dropsBuilt = false;
  private phase = 0; // 0..1 along route, ping-pongs
  private dir = 1;
  private rp = new THREE.Vector3();
  private bx = PIER.x; private by = 30; private bz = PIER.z;
  private dwell = 0;
  private riding = false;
  private targetIdx = -1;
  private divertFrom = new THREE.Vector3();
  private divertTo = new THREE.Vector3();
  private divertT = 0; private diverting = false;
  private holdT = 0; private holdProgress = 0;
  private hintUntil = 0;
  private wasActive = false; private announced = false;
  private ambient = 0; // falling-sack cycle clock
  private dummy = new THREE.Object3D();
  private hint: HTMLDivElement;
  private lastHint = '';
  readonly position = new THREE.Vector3();
  private seed = 3741;

  constructor(private game: Game) {
    (game as any).skyPost = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.dwell = 20; // start dwelling at the pier so a shift is available at once
    this.buildBalloon();
    this.buildSacks();
    this.buildPeople();
    this.buildDrops();
  }

  debug() {
    return {
      active: this.riding || this.wasActive, visible: this.balloon.visible,
      altitude: +this.by.toFixed(1), sacks: this.drops.filter((d) => d.delivered).length,
      drops: this.drops.length, riding: this.riding, phase: +this.phase.toFixed(3),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private rnd() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return ((this.seed >>> 8) % 10000) / 10000; }

  private buildDrops() {
    const roofs = (this.game.city.baseJumpRoofs ?? []).slice(0, 4);
    const src = roofs.length >= 4 ? roofs : FALLBACK_ROOFS;
    this.drops = src.map((r) => ({ name: r.name, x: r.x, z: r.z, roofY: r.roofY, delivered: false }));
    this.dropsBuilt = true;
  }

  private buildBalloon() {
    const parts: THREE.BufferGeometry[] = [];
    // Envelope: tapered sphere with dark/white longitude stripes.
    const env = new THREE.SphereGeometry(3, 20, 14).toNonIndexed();
    const ep = env.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) {
      let px = ep.getX(i), py = ep.getY(i), pz = ep.getZ(i);
      if (py > 1.2) { const f = 1 - 0.35 * Math.pow((py - 1.2) / 1.8, 2); px *= f; pz *= f; }
      ep.setXYZ(i, px, py, pz);
      const sector = Math.floor((((Math.atan2(px, pz) + Math.PI) / (Math.PI * 2)) * 8) % 8);
      const v = sector % 2 === 0 ? 1 : 0.35;
      col[i * 3] = v * 1.15; col[i * 3 + 1] = v * 0.55; col[i * 3 + 2] = v * 0.35;
    }
    env.setAttribute('color', new THREE.BufferAttribute(col, 3));
    env.computeVertexNormals();
    parts.push(env);
    // Ropes, basket, mail bag, post lamps (bright = dusk glow).
    for (const sx of [-1.6, 1.6]) for (const sz of [-1.6, 1.6]) {
      parts.push(tint(new THREE.CylinderGeometry(0.05, 0.05, 1.6, 5).translate(sx, -3.9, sz), 0x3a322a));
    }
    parts.push(tint(new THREE.BoxGeometry(1.6, 0.9, 1.6).translate(0, -5.0, 0), 0x8a5a2e));
    parts.push(tint(new THREE.BoxGeometry(1.85, 0.14, 1.85).translate(0, -4.52, 0), 0x5a3a1e));
    parts.push(tint(new THREE.BoxGeometry(1.1, 0.75, 0.85).translate(0.55, -5.7, 0), 0xc9a227));
    parts.push(tint(new THREE.SphereGeometry(0.16, 8, 6).translate(-0.7, -4.3, 0.7), 0xffe9a8));
    parts.push(tint(new THREE.SphereGeometry(0.16, 8, 6).translate(0.7, -4.3, -0.7), 0xffe9a8));
    const mat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.08, flatShading: true });
    this.balloon = new THREE.Mesh(mergeGeos(parts, true), mat);
    this.balloon.name = 'skypost-balloon';
    this.balloon.frustumCulled = false;
    this.balloon.visible = false;
    this.game.gfx.scene.add(this.balloon);
  }

  private buildSacks() {
    const geo = tint(new THREE.BoxGeometry(0.85, 0.6, 0.6), 0xd8c49a);
    const mat = mats.std({ vertexColors: true, roughness: 0.9 });
    this.sacks = new THREE.InstancedMesh(geo, mat, 10);
    this.sacks.name = 'skypost-sacks';
    this.sacks.frustumCulled = false;
    this.sacks.visible = false;
    this.sacks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.sacks);
  }

  private buildPeople() {
    // Low-poly person: legs, torso, head merged, tinted per instance.
    const parts: THREE.BufferGeometry[] = [
      tint(new THREE.BoxGeometry(0.34, 0.75, 0.22).translate(0, 0.38, 0), 0x2b3a55),
      tint(new THREE.BoxGeometry(0.55, 0.65, 0.3).translate(0, 1.1, 0), 0xd8d8d8),
      tint(new THREE.BoxGeometry(0.3, 0.32, 0.3).translate(0, 1.6, 0), 0xe8b98a),
    ];
    const mat = mats.std({ vertexColors: true, roughness: 0.85, flatShading: true });
    this.people = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mat, 12);
    this.people.name = 'skypost-people';
    this.people.frustumCulled = false;
    this.people.visible = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const shirts = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0x22d8ff, 0x4ad8c8, 0xff9a3d, 0x8a5a2e, 0x5a6ad8];
    const c = new THREE.Color();
    for (let i = 0; i < 12; i++) { c.setHex(shirts[i]); this.people.setColorAt(i, c); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people, act: (i) => (i < 4 ? 'work' : i % 3 ? 'stand' : 'talk') });
  }

  private routePoint(out: THREE.Vector3) {
    out.set(PIER.x + (JETTY.x - PIER.x) * this.phase, 30 + Math.sin(this.phase * Math.PI) * 5, PIER.z + (JETTY.z - PIER.z) * this.phase);
    return out;
  }

  private nearRoute(p: { x: number; z: number }) {
    const dx = JETTY.x - PIER.x, dz = JETTY.z - PIER.z;
    const t = Math.max(0, Math.min(1, ((p.x - PIER.x) * dx + (p.z - PIER.z) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(p.x - (PIER.x + dx * t), p.z - (PIER.z + dz * t));
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const open = tod >= START_H && tod < END_H;
    if (!open || this.nearRoute(p) > MAX_DIST) {
      if (this.riding) this.endShift(false);
      this.wasActive = false; this.announced = false;
      this.balloon.visible = false; this.sacks.visible = false; this.people.visible = false;
      this.setHint('');
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'SKY POST OFFICE', small: 'Balloon post to Fortuna - E at the pier basket for a shift' });
      }
    }
    const t = g.time;

    // ---- flight: ambient ping-pong, or diverted while riding ----
    if (this.diverting) {
      this.divertT += dt / DIVERT_TIME;
      if (this.divertT >= 1) {
        this.diverting = false; this.holdT = 0; this.holdProgress = 0;
        this.bx = this.divertTo.x; this.by = this.divertTo.y; this.bz = this.divertTo.z;
      } else {
        const e = this.divertT * this.divertT * (3 - 2 * this.divertT);
        this.bx = this.divertFrom.x + (this.divertTo.x - this.divertFrom.x) * e;
        this.by = this.divertFrom.y + (this.divertTo.y - this.divertFrom.y) * e;
        this.bz = this.divertFrom.z + (this.divertTo.z - this.divertFrom.z) * e;
      }
    } else if (this.targetIdx >= 0) {
      // Holding over a drop roof.
      this.holdT += dt;
      if (this.riding && g.input.down('KeyE') && !g.player.vehicle) this.holdProgress += dt;
      else this.holdProgress = Math.max(0, this.holdProgress - dt * 2);
      if (this.holdProgress >= HOLD_TIME) {
        this.drops[this.targetIdx].delivered = true;
        g.bus.emit('toast', { big: 'SACK RELEASED', small: `${this.drops[this.targetIdx].name} - ${this.drops.filter((d) => d.delivered).length}/4` });
        this.nextTarget();
      } else if (this.holdT > HOLD_WINDOW) {
        g.bus.emit('toast', { big: 'DROP MISSED', small: `${this.drops[this.targetIdx].name} sack resets for next flight` });
        this.nextTarget();
      }
      this.by += Math.sin(t * 1.3) * dt * 0.35;
    } else {
      this.phase += (this.dir * dt) / LEG;
      if (this.phase >= 1) { this.phase = 1; this.dir = -1; this.dwell = 20; }
      else if (this.phase <= 0) { this.phase = 0; this.dir = 1; this.dwell = 20; }
      if (this.dwell > 0) {
        this.dwell -= dt;
        this.bx = this.dir > 0 ? PIER.x : JETTY.x;
        this.bz = this.dir > 0 ? PIER.z : JETTY.z;
        this.by = 28 + Math.sin(t * 0.8) * 1.2;
      } else {
        this.routePoint(this.rp);
        this.bx = this.rp.x; this.bz = this.rp.z;
        this.by = this.rp.y + Math.sin(t * 0.9) * 1.4;
      }
    }
    this.position.set(this.bx, this.by, this.bz);
    this.balloon.position.copy(this.position);
    this.balloon.rotation.set(Math.sin(t * 0.6) * 0.02, Math.atan2(JETTY.x - PIER.x, JETTY.z - PIER.z) + Math.sin(t * 0.12) * 0.1, Math.cos(t * 0.5) * 0.02);
    this.balloon.visible = true;

    // ---- sacks: 4 hang under the basket, 6 fall in a staggered ambient cycle ----
    for (let i = 0; i < 10; i++) {
      if (i < 4) {
        this.dummy.position.set(this.bx + (i - 1.5) * 0.9, this.by - 6.2, this.bz + (i % 2 ? 0.4 : -0.4));
        this.dummy.rotation.set(0, t * 0.4 + i, 0); this.dummy.scale.setScalar(1);
      } else {
        const f = ((this.ambient * 0.16 + (i - 4) * 0.17) % 1); // 0..1 fall cycle
        this.dummy.position.set(this.bx + Math.sin(i * 2.1) * 1.5, this.by - 6 - f * 26, this.bz + Math.cos(i * 1.7) * 1.5);
        this.dummy.rotation.set(t * 1.2 + i, i, 0); this.dummy.scale.setScalar(f > 0.92 ? 0.001 : 1);
      }
      this.dummy.updateMatrix();
      this.sacks.setMatrixAt(i, this.dummy.matrix);
    }
    this.ambient += dt;
    this.sacks.instanceMatrix.needsUpdate = true;
    this.sacks.visible = true;

    // ---- pier crew + customer queue (only near the pier) ----
    const pierDist = Math.hypot(p.x - PIER.x, p.z - PIER.z);
    this.people.visible = pierDist < MAX_DIST;
    if (this.people.visible) {
      for (let i = 0; i < 12; i++) {
        const crew = i < 4;
        const lx = PIER.x + (crew ? -3.5 + i * 2.3 : -6 + (i - 4) * 1.3);
        const lz = PIER.z + (crew ? 3 : 1.5 + ((i - 4) % 3) * 0.6);
        this.dummy.position.set(lx, 0.18 + Math.abs(Math.sin(t * 1.6 + i * 1.3)) * 0.05, lz);
        this.dummy.rotation.set(0, crew ? Math.PI : -Math.PI / 2 + Math.sin(t * 0.7 + i) * 0.15, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        this.people.setMatrixAt(i, this.dummy.matrix);
      }
      this.people.instanceMatrix.needsUpdate = true;
    }

    // ---- hint blip while a postcard hint is live ----
    if (t < this.hintUntil && this.drops.length > 0) {
      const d = this.drops.find((x) => !x.delivered) ?? this.drops[0];
      g.frameBlips.push({ x: d.x, z: d.z, color: '#ffd23f' });
    }

    // ---- interactions ----
    if (!g.player.vehicle) {
      const atBasket = Math.hypot(p.x - PIER.x, p.z - PIER.z) < 4.5;
      const atPostbox = Math.hypot(p.x - (PIER.x + 2.4), p.z - (PIER.z + 2.2)) < 2.2;
      if (this.riding) {
        this.setHint(`DELIVERING ${this.drops.filter((d) => d.delivered).length}/4 - hold E over a roof drop point`);
      } else if (atBasket && this.phase === 0 && this.dwell > 0) {
        this.setHint('E - Balloon post shift, 10 dollars');
        if (g.input.pressed('KeyE') && g.player.cash >= SHIFT_COST) this.startShift();
      } else if (atPostbox) {
        this.setHint('E - Stamped postcard, 5 dollars');
        if (g.input.pressed('KeyE') && g.player.cash >= POSTCARD_COST) this.buyPostcard();
      } else this.setHint('');
    } else this.setHint('');

    // Carry the rider with the basket.
    if (this.riding && !g.player.vehicle) {
      g.player.position.set(this.bx, this.by - 5.1, this.bz);
    }
  }

  private startShift() {
    const g = this.game;
    g.bus.emit('cash', { amount: -SHIFT_COST, reason: 'balloon post shift' });
    for (const d of this.drops) d.delivered = false;
    this.riding = true;
    this.targetIdx = 0;
    this.divertFrom.set(this.bx, this.by, this.bz);
    this.divertTo.set(this.drops[0].x, this.drops[0].roofY + 11, this.drops[0].z);
    this.divertT = 0; this.diverting = true;
    g.bus.emit('toast', { big: 'SKY POST SHIFT', small: `Ride to ${this.drops[0].name} - hold E for 2 s to release` });
  }

  private nextTarget() {
    this.targetIdx++;
    if (this.targetIdx >= this.drops.length) { this.endShift(true); return; }
    this.divertFrom.set(this.bx, this.by, this.bz);
    this.divertTo.set(this.drops[this.targetIdx].x, this.drops[this.targetIdx].roofY + 11, this.drops[this.targetIdx].z);
    this.divertT = 0; this.diverting = true;
    this.game.bus.emit('toast', { big: 'NEXT DROP', small: this.drops[this.targetIdx].name });
  }

  private endShift(finished: boolean) {
    if (!this.riding) return;
    this.riding = false; this.targetIdx = -1; this.diverting = false;
    const delivered = this.drops.filter((d) => d.delivered).length;
    if (finished && delivered === 4) {
      const pay = 200 + Math.floor(this.rnd() * 201);
      this.game.bus.emit('cash', { amount: pay, reason: 'balloon post deliveries' });
      this.game.bus.emit('toast', { big: 'ALL SACKS DELIVERED', small: `+${pay} dollars - the pier crew cheers` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${delivered}/4 sacks delivered - no payout` });
    }
    this.setHint('');
  }

  private buyPostcard() {
    const g = this.game;
    g.bus.emit('cash', { amount: -POSTCARD_COST, reason: 'stamped postcard' });
    g.player.health = Math.min(100, g.player.health + 10);
    this.hintUntil = g.time + 600;
    g.bus.emit('toast', { big: 'POSTCARD SENT', small: 'Hint blip to the next drop roof for 10 minutes' });
  }
}
