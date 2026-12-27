/**
 * Palm Flats Mini Golf - the Bank Shot rebuild (S3423).
 * One green, one coral wall, one cup. The wall is the aim: a shot from the
 * tee at (369,-35) aimed north-west banks off the diagonal coral wall
 * (364,-37) -> (368,-44) and comes back east into the cup at (375,-42).
 * A straight-in sink costs 10 s. Bank 6 in 120 s for PAY.job.
 * Sand stucco front on the north edge, coral rails, turquoise flag lamp
 * and ball on one unique emissive material, one ring, one parked car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from '../systems/Bank';

const CX = 369, CZ = -41;
const NEAR = 300;
const TEE = { x: 369, z: -35 }, CUP = { x: 375, z: -42 };
const RACK = { x: 365.5, z: -45.2 };
const WALL = { x1: 364, z1: -37, x2: 368, z2: -44 };
const MINX = 362, MAXX = 376, MINZ = -46, MAXZ = -33;
const BALL_R = 0.13, CUP_R = 0.6, FRICTION = 1.8, WALL_BOUNCE = 0.88, RAIL_BOUNCE = 0.72;
const ROUND_S = 120, NEED = 6, PERFECT_AIM = -0.42, PERFECT_POWER = 0.71;
const SAND = 0xd8c49a, STUCCO = 0xe8dcc0, CORAL = 0xff6a5e, TURQ = 0x2fd8ff, GREEN = 0x6fae5a;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}

export class RoomMiniGolf implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private kitGeo!: THREE.BufferGeometry;
  private ballGeo = new THREE.SphereGeometry(BALL_R, 12, 10);
  private flagGeo = new THREE.BoxGeometry(0.95, 0.5, 0.04);
  private putterGeo!: THREE.BufferGeometry;
  private ball!: THREE.Mesh;
  private flag!: THREE.Mesh;
  private putter!: THREE.Mesh;
  private glowMat = mats.unique({ color: 0x0d3a44, emissive: TURQ, emissiveIntensity: 1.4, roughness: 0.4 });
  private standMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.02 });
  private shown = false;
  private lastBx = NaN; private lastBz = NaN;
  private lastGlow = -1; private lastFlag = NaN;
  private lastPutterAim = NaN; private lastPutterX = NaN; private lastPutterZ = NaN;
  private ring!: InstHandle;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private mode: 'idle' | 'aim' | 'charge' | 'roll' = 'idle';
  private active = false;
  private timeLeft = ROUND_S;
  private banked = 0; private straight = 0; private shots = 0;
  private aim = PERFECT_AIM; private chargePow = 0; private prevE = false;
  private bx = TEE.x; private bz = TEE.z; private vx = 0; private vz = 0;
  private bankedThisShot = false; private bankToasted = false;
  private pulseT = 0;

  constructor(private game: Game) {
    (game as any).minigolf = this;
    this.group.name = 'palm-flats-mini-golf';
    this.buildKit();
    this.ball = new THREE.Mesh(this.ballGeo, this.glowMat);
    this.ball.name = 'minigolf-bank-ball'; this.group.add(this.ball);
    this.flag = new THREE.Mesh(this.flagGeo, this.glowMat);
    this.flag.position.set(CUP.x + 0.5, 1.75, CUP.z); this.group.add(this.flag);
    this.putter = new THREE.Mesh(this.putterGeo, this.standMat);
    this.putter.visible = false; this.group.add(this.putter);
    this.ring = inst.add('ring', { x: TEE.x, y: 0.05, z: TEE.z, scale: 1.5, color: TURQ, owner: this.group });
    props.add(this.group, 'neon', { x: 365.75, y: 3.9, z: -46.9, rotY: Math.PI, text: 'MINI GOLF', color: CORAL });
    props.add(this.group, 'desk', { x: RACK.x, z: RACK.z, rotY: Math.PI, text: 'BALL RACK', color: CORAL });
    props.add(this.group, 'lamp', { x: 371.5, z: -46, color: 0xffd23f });
    props.add(this.group, 'stall', { x: 373, z: -33.5, rotY: Math.PI, text: 'PALMS', color: TURQ });
    props.add(this.group, 'floodlight', { x: 362.5, z: -33.5, rotY: Math.PI, color: 0xfff2cc });
    props.add(this.group, 'cones', { x: 369, z: -32.4, rotY: Math.PI, color: CORAL });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    if ('sedan' in VEHICLE_SPECS) {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(339.5, 0.9, -41), Math.PI / 2, 0x2fd8ff);
      this.car.input.handbrake = true;
    }
    this.placeBall();
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, banked: this.banked, straight: this.straight, shots: this.shots, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), mode: this.mode, ball: [Math.round(this.bx * 10) / 10, Math.round(this.bz * 10) / 10] };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.game.player.frozen = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.kitGeo?.dispose(); this.ballGeo.dispose(); this.flagGeo.dispose(); this.putterGeo?.dispose();
    this.glowMat.dispose();
    this.ring?.remove(); this.hud?.remove();
    delete (this.game as any).minigolf;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(16, 0.07, 15), CX, 0.035, -39.5, 0, 0, 0, SAND)); // sand apron
    parts.push(part(new THREE.BoxGeometry(14, 0.12, 13), CX, 0.08, -39.5, 0, 0, 0, GREEN)); // the green
    parts.push(part(new THREE.BoxGeometry(14, 0.12, 13), CX, 0.09, -39.5, 0, 0, 0, 0x7cb866));
    // coral rails round the green (low, bounce only - the coral wall is what banks)
    const rail = (x: number, z: number, w: number, d: number) => parts.push(part(new THREE.BoxGeometry(w, 0.42, d), x, 0.25, z, 0, 0, 0, CORAL));
    rail(CX, MINZ - 0.15, 14.6, 0.3); rail(CX, MAXZ + 0.15, 14.6, 0.3);
    rail(MINX - 0.15, -39.5, 0.3, 13.6); rail(MAXX + 0.15, -39.5, 0.3, 13.6);
    // the coral bank wall: diagonal, thick enough to read, angled to throw the ball east
    const wl = Math.hypot(WALL.x2 - WALL.x1, WALL.z2 - WALL.z1);
    const wang = Math.atan2(WALL.x2 - WALL.x1, WALL.z2 - WALL.z1);
    parts.push(part(new THREE.BoxGeometry(0.34, 0.62, wl), (WALL.x1 + WALL.x2) / 2, 0.35, (WALL.z1 + WALL.z2) / 2, 0, wang, 0, CORAL));
    parts.push(part(new THREE.BoxGeometry(0.4, 0.12, wl), (WALL.x1 + WALL.x2) / 2, 0.68, (WALL.z1 + WALL.z2) / 2, 0, wang, 0, 0xfff2cc));
    // sand stucco front, north edge, facing the show camera (-z)
    parts.push(part(new THREE.BoxGeometry(6.6, 3.3, 0.5), 365.75, 1.65, -46.6, 0, 0, 0, STUCCO));
    parts.push(part(new THREE.BoxGeometry(6.6, 0.5, 0.56), 365.75, 3.45, -46.6, 0, 0, 0, CORAL)); // coral rail cap
    parts.push(part(new THREE.BoxGeometry(7.2, 0.18, 1.1), 365.75, 3.62, -46.6, 0, 0, 0, 0xb98d5a)); // roof slab
    parts.push(part(new THREE.BoxGeometry(6.0, 0.7, 0.54), 365.75, 2.9, -46.6, 0, 0, 0, 0x2a6f7a)); // turquoise band
    parts.push(part(new THREE.BoxGeometry(0.9, 2.2, 0.6), 362.6, 1.1, -46.6, 0, 0, 0, 0x9a6a35)); // door post
    parts.push(part(new THREE.BoxGeometry(0.9, 2.2, 0.6), 368.9, 1.1, -46.6, 0, 0, 0, 0x9a6a35));
    // cup + turquoise flag pole
    parts.push(part(new THREE.CylinderGeometry(0.6, 0.6, 0.14, 14), CUP.x, 0.15, CUP.z, 0, 0, 0, 0x111111));
    parts.push(part(new THREE.CylinderGeometry(0.035, 0.035, 2.1, 8), CUP.x, 1.1, CUP.z, 0, 0, 0, 0xdddddd));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.18, 1.1), TEE.x, 0.16, TEE.z, 0, 0, 0, 0xffffff)); // tee mat
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 2.2), 369, 0.2, -46.2, 0, 0, 0, CORAL)); // front step trim
    const kit = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!kit) return;
    this.kitGeo = kit;
    this.group.add(new THREE.Mesh(this.kitGeo, this.standMat));
    const pp: THREE.BufferGeometry[] = [];
    pp.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.95, 8), 0, 0.48, 0, 0, 0, 0.5, 0x8a5a2b));
    pp.push(part(new THREE.BoxGeometry(0.3, 0.09, 0.07), 0.34, 0.07, 0, 0, 0, 0, 0x222222));
    const putter = mergeGeometries(pp, false);
    pp.forEach((g) => g.dispose());
    if (!putter) return;
    this.putterGeo = putter;
  }

  private placeBall() {
    if (this.bx === this.lastBx && this.bz === this.lastBz) return;
    this.lastBx = this.bx; this.lastBz = this.bz;
    this.ball.position.set(this.bx, 0.26, this.bz);
  }

  private setShown(v: boolean) {
    if (this.shown === v) return;
    this.shown = v; this.group.visible = v;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRound() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'Mini Golf Bank Shot round')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a Bank Shot round`);
      return;
    }
    this.active = true; this.timeLeft = ROUND_S; this.banked = 0; this.straight = 0; this.shots = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'minigolf-bank', text: 'Bank Shot: 6 banked sinks in 120 s' });
    this.game.hud.toast('BANK SHOT', `Bank it off the coral wall - ${NEED} sinks in ${ROUND_S}s. Straight in costs 10s.`);
    this.toTee();
  }

  private toTee() {
    this.bx = TEE.x; this.bz = TEE.z; this.vx = 0; this.vz = 0;
    this.aim = PERFECT_AIM; this.chargePow = 0; this.bankedThisShot = false; this.bankToasted = false;
    this.mode = 'aim';
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(TEE.x, 0.1, TEE.z + 1.2));
    this.placeBall();
  }

  private endRound(win: boolean) {
    this.active = false; this.mode = 'idle'; this.putter.visible = false;
    this.game.player.frozen = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'minigolf-bank' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Mini Golf Bank Shot round' });
      this.game.hud.toast('ROUND BANKED', `6 banked sinks - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'minigolf-bank' });
      this.game.hud.toast('TIME UP', `${this.banked}/${NEED} banked sinks - the wall wins this time`);
    }
  }

  private shoot(powerFrac: number) {
    if (this.mode !== 'aim' && this.mode !== 'charge') return;
    this.shots++;
    const sp = 3 + 7 * Math.max(0.1, Math.min(1, powerFrac));
    this.vx = Math.sin(this.aim) * sp; this.vz = -Math.cos(this.aim) * sp;
    this.mode = 'roll'; this.bankedThisShot = false; this.bankToasted = false; this.putter.visible = false;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(this.bx, 1, this.bz) });
  }

  private sink() {
    this.vx = 0; this.vz = 0;
    if (this.bankedThisShot) {
      this.banked++;
      this.game.hud.toast('BANKED!', `${this.banked}/${NEED} off the coral wall`);
      if (this.banked >= NEED) { this.endRound(true); return; }
    } else {
      this.straight++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('STRAIGHT IN', '-10s - bank it off the coral wall next time');
      if (this.timeLeft <= 0) { this.endRound(false); return; }
    }
    this.toTee();
  }

  private collide() {
    // outer rails
    if (this.bx < MINX + BALL_R) { this.bx = MINX + BALL_R; if (this.vx < 0) this.vx = -this.vx * RAIL_BOUNCE; }
    if (this.bx > MAXX - BALL_R) { this.bx = MAXX - BALL_R; if (this.vx > 0) this.vx = -this.vx * RAIL_BOUNCE; }
    if (this.bz < MINZ + BALL_R) { this.bz = MINZ + BALL_R; if (this.vz < 0) this.vz = -this.vz * RAIL_BOUNCE; }
    if (this.bz > MAXZ - BALL_R) { this.bz = MAXZ - BALL_R; if (this.vz > 0) this.vz = -this.vz * RAIL_BOUNCE; }
    // the coral wall: closest point on the segment, reflect about its normal
    const ex = WALL.x2 - WALL.x1, ez = WALL.z2 - WALL.z1, l2 = ex * ex + ez * ez;
    const t = Math.max(0, Math.min(1, ((this.bx - WALL.x1) * ex + (this.bz - WALL.z1) * ez) / l2));
    const px = WALL.x1 + ex * t, pz = WALL.z1 + ez * t;
    const dx = this.bx - px, dz = this.bz - pz, d = Math.hypot(dx, dz);
    if (d > 0.001 && d < BALL_R + 0.18) {
      const nx = dx / d, nz = dz / d;
      this.bx = px + nx * (BALL_R + 0.18); this.bz = pz + nz * (BALL_R + 0.18);
      const dot = this.vx * nx + this.vz * nz;
      if (dot < 0) {
        this.vx = (this.vx - 2 * dot * nx) * WALL_BOUNCE;
        this.vz = (this.vz - 2 * dot * nz) * WALL_BOUNCE;
        if (!this.bankedThisShot) {
          this.bankedThisShot = true;
          if (!this.bankToasted) { this.bankToasted = true; this.game.hud.toast('OFF THE WALL', 'Now ride it into the cup'); }
        }
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setShown(false); return; }
    if (this.disposed || dt <= 0) return;
    this.setShown(true);
    this.pulseT += dt;
    const glow = this.active ? 1.9 + Math.sin(this.pulseT * 6) * 0.7 : 1.3 + Math.sin(this.pulseT * 2.4) * 0.3;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    const flagA = Math.sin(this.pulseT * 2.2) * 0.45;
    if (Math.abs(flagA - this.lastFlag) > 0.001) { this.lastFlag = flagA; this.flag.rotation.y = flagA; }
    if (!this.active) { this.setHud(''); this.rackOffer(); return; }
    const d = Math.min(dt, 0.05);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRound(false); return; }
    if (this.game.dead || this.game.player.vehicle) { this.endRound(false); return; }
    const inp = this.game.input;
    if (inp.pressed('KeyQ')) { this.endRound(false); return; }
    if (this.mode === 'aim' || this.mode === 'charge') {
      this.aim = THREE.MathUtils.clamp(this.aim + inp.axis('KeyA', 'KeyD') * 1.9 * d, -1.1, 1.1);
      const down = inp.down('KeyE');
      if (down && !this.prevE) { this.mode = 'charge'; this.chargePow = 0; }
      if (this.mode === 'charge') {
        if (down) this.chargePow = Math.min(1, this.chargePow + d / 1.1);
        else { this.prevE = down; this.shoot(this.chargePow); this.setHud(this.hudText()); return; }
      }
      this.prevE = down;
      const px = this.bx - Math.sin(this.aim) * 0.55, pz = this.bz + Math.cos(this.aim) * 0.55;
      if (px !== this.lastPutterX || pz !== this.lastPutterZ || this.aim !== this.lastPutterAim) {
        this.lastPutterX = px; this.lastPutterZ = pz; this.lastPutterAim = this.aim;
        if (!this.putter.visible) this.putter.visible = true;
        this.putter.position.set(px, 0.3, pz);
        this.putter.rotation.set(0, this.aim, 0);
      }
      this.offerAim();
      this.setHud(this.hudText());
      return;
    }
    if (this.mode === 'roll') {
      const sp = Math.hypot(this.vx, this.vz);
      if (sp > 0) { const nd = Math.max(0, sp - FRICTION * d); this.vx *= nd / sp; this.vz *= nd / sp; }
      this.bx += this.vx * d; this.bz += this.vz * d;
      this.collide();
      this.placeBall();
      if (Math.hypot(this.bx - CUP.x, this.bz - CUP.z) < CUP_R) { this.sink(); return; }
      if (Math.hypot(this.vx, this.vz) < 0.15) { this.vx = 0; this.vz = 0; this.toTee(); }
      this.setHud(this.hudText());
    }
  }

  private hudText(): string {
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    if (this.mode === 'roll') return `BANK SHOT  ${this.banked}/${NEED} banked  ·  ${secs}s left${this.bankedThisShot ? '  ·  OFF THE WALL' : ''}`;
    const aimDeg = Math.round(-this.aim * 180 / Math.PI);
    return `BANK SHOT  ${this.banked}/${NEED} banked  ·  ${secs}s left  ·  Aim ${aimDeg} deg  ·  Power ${Math.round(this.chargePow * 100)}%`;
  }

  private offerAim() {
    const it = (this.game as any).interact;
    if (!it?.offer) return;
    const y = 1;
    it.offer({ id: 'minigolf-aim-left', x: this.bx, y, z: this.bz, r: 3, priority: 5, label: 'Aim left', act: () => { this.aim = THREE.MathUtils.clamp(this.aim - 0.05, -1.1, 1.1); } });
    it.offer({ id: 'minigolf-aim-right', x: this.bx, y, z: this.bz, r: 3, priority: 5, label: 'Aim right', act: () => { this.aim = THREE.MathUtils.clamp(this.aim + 0.05, -1.1, 1.1); } });
    it.offer({ id: 'minigolf-bank-shot', x: this.bx, y, z: this.bz, r: 3, priority: 6, label: `Bank shot - aim ${Math.round(-this.aim * 180 / Math.PI)} deg`, act: () => this.shoot(PERFECT_POWER) });
  }

  // rack offer is handled in update below via a separate small path to keep far frames cheap
  private rackOffer() {
    if (this.active || this.disposed) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - RACK.x) ** 2 + (p.z - RACK.z) ** 2 > 12.25) return;
    (this.game as any).interact?.offer({
      id: 'minigolf-rack', x: RACK.x, y: 1, z: RACK.z, r: 3.5, priority: 4,
      label: `Bank Shot round - ${PAY.petty} dollars, ${NEED} banked sinks in ${ROUND_S}s, pays ${PAY.job} dollars`,
      act: () => this.startRound(),
    });
  }
}
