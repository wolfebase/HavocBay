/**
 * S2118 - Rodeo Stay-On. The bull telegraphs every kick: head turns, ring
 * flashes, HUD calls LEAN LEFT / RIGHT. Lean INTO the buck (A / D or stick)
 * to ride it out; lean the wrong way or freeze and the bull throws you.
 * Survive 4 buck cycles in 4 minutes for PAY.big. Jumping off early pays
 * only per cycle survived; a bad-buck throw pays nothing. Either exit
 * costs a 10 s lockout. One bull, one ring batch, one blip, 10 Hz buck
 * checks only while riding.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1280, CZ = -454, NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;
const RIDE_S = 240, NEED_CYCLES = 4, LOCKOUT_S = 10;
const ARENA_R = 9, RIDE_R = 5.5;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function gyOf(game: Game, x: number, z: number, fallback: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* prop fallback */ }
  return fallback;
}

export class RodeoStayOn implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3c', size: 9 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 57.4;

  private bull = new THREE.Group();
  private head = new THREE.Group();
  private legs: THREE.Group[] = [];
  private body!: THREE.Mesh;
  private tail!: THREE.Mesh;
  private rider = new THREE.Group();
  private riderBody!: THREE.Mesh;
  private orbit = 0;

  private riding = false;
  private phase: 'tele' | 'buck' | 'rest' = 'rest';
  private phaseT = 0;
  private cycles = 0;
  private timeLeft = RIDE_S;
  private stability = 100;
  private lean = 0;
  private leanV = 0;
  private buckDir = 1;
  private buckPower = 1;
  private buckResolved = false;
  private tickAcc = 0;
  private lockout = 0;
  private raining = false;
  private gust = 0;
  private wxAcc = 0;
  private idleT = 0;
  private lastRingState = '';

  constructor(private game: Game) {
    (game as any).rodeoStayOn = this;
    this.gy = gyOf(this.game, CX, CZ, 57.4);
    this.group.name = 'rodeo-stay-on';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 3, { owner: this.group, color: 0xff8a3c });
    this.paintRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopRide('thrown', true); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'rodeo', name: 'RODEO', glyph: 'R', bg: '#8a3a1f', rows: () => [
        { t: 'Rodeo Stay-On', s: this.riding ? `Buck ${this.cycles}/${NEED_CYCLES} - ${Math.ceil(this.timeLeft)}s` : `11:00-19:00 at ${CX}, ${CZ}`, c: '#ff8a3c' },
        { t: 'Ride the bull', s: `${NEED_CYCLES} bucks pays ${PAY.big} dollars`, act: () => this.startRide() },
      ] });
    }
  }

  busy(): boolean { return this.riding; }

  private box(w: number, h: number, d: number): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d); this.geos.push(g); return g;
  }

  private build() {
    // Fence posts: one merged mesh, wooden rail ring around the arena.
    const parts: THREE.BufferGeometry[] = [];
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = CX + Math.cos(a) * (ARENA_R + 2), z = CZ + Math.sin(a) * (ARENA_R + 2);
      const y = gyOf(this.game, x, z, this.gy);
      const g = new THREE.BoxGeometry(0.28, 1.15, 0.28).toNonIndexed(); g.translate(x, y + 0.57, z); parts.push(g);
    }
    const fence = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (fence) {
      this.geos.push(fence);
      const mesh = new THREE.Mesh(fence, mats.std({ color: 0x7a5230, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Dressing: stall, crates, neon (one accent colour, R23).
    const sy = gyOf(this.game, CX - 15, CZ + 12, this.gy);
    props.add(this.group, 'stall', { x: CX - 15, y: sy, z: CZ + 12, rotY: 0.35, text: 'RODEO TICKETS', color: 0xff8a3c });
    const cy = gyOf(this.game, CX + 13, CZ + 14, this.gy);
    props.add(this.group, 'crates', { x: CX + 13, y: cy, z: CZ + 14, rotY: -0.25, color: 0xb07a3a });
    const ny = gyOf(this.game, CX, CZ - 16, this.gy);
    props.add(this.group, 'neon', { x: CX, y: ny + 4.2, z: CZ - 16, text: 'RODEO', color: 0xff8a3c });
    const ly = gyOf(this.game, CX - 18, CZ - 6, this.gy);
    props.add(this.group, 'lamp', { x: CX - 18, y: ly, z: CZ - 6 });
    this.buildBull();
  }

  private buildBull() {
    const hide = mats.std({ color: 0x4a2c18, roughness: 0.85 });
    const dark = mats.std({ color: 0x2c180c, roughness: 0.9 });
    const hornM = mats.std({ color: 0xe8dcc0, roughness: 0.35 });
    const saddleM = mats.std({ color: 0xc23a24, roughness: 0.7 });
    this.bull.position.set(CX, this.gy, CZ);
    const bodyG = this.box(2.1, 1.15, 1.15);
    this.body = new THREE.Mesh(bodyG, hide);
    this.body.position.y = 1.25; this.body.castShadow = false;
    this.bull.add(this.body);
    const chest = new THREE.Mesh(this.box(0.9, 1.2, 1.2), hide);
    chest.position.set(-0.95, 1.2, 0); this.bull.add(chest);
    // Head pivot at the front of the body: turns to telegraph the kick.
    this.head.position.set(-1.25, 1.45, 0);
    const skull = new THREE.Mesh(this.box(0.75, 0.62, 0.55), hide);
    skull.position.set(-0.35, 0.05, 0); this.head.add(skull);
    for (const s of [-1, 1]) {
      const horn = new THREE.Mesh(this.box(0.55, 0.14, 0.14), hornM);
      horn.position.set(-0.45, 0.42, s * 0.42); horn.rotation.z = -0.35 * s; horn.rotation.y = 0.3 * s;
      this.head.add(horn);
      const ear = new THREE.Mesh(this.box(0.35, 0.12, 0.3), dark);
      ear.position.set(-0.2, 0.2, s * 0.45); this.head.add(ear);
    }
    const nose = new THREE.Mesh(this.box(0.3, 0.3, 0.45), dark);
    nose.position.set(-0.78, -0.12, 0); this.head.add(nose);
    this.bull.add(this.head);
    // Legs: pivot groups at hip height so kicks swing from the top.
    const legPos: [number, number][] = [[-0.85, 0.38], [-0.85, -0.38], [0.85, 0.38], [0.85, -0.38]];
    for (const [lx, lz] of legPos) {
      const pivot = new THREE.Group(); pivot.position.set(lx, 0.95, lz);
      const leg = new THREE.Mesh(this.box(0.26, 1.0, 0.26), hide);
      leg.position.y = -0.5; pivot.add(leg);
      this.bull.add(pivot); this.legs.push(pivot);
    }
    this.tail = new THREE.Mesh(this.box(0.12, 0.9, 0.12), dark);
    this.tail.position.set(1.15, 1.35, 0); this.tail.rotation.z = 0.3;
    this.bull.add(this.tail);
    const saddle = new THREE.Mesh(this.box(0.8, 0.16, 0.9), saddleM);
    saddle.position.set(0.1, 1.92, 0); this.bull.add(saddle);
    // Rider: a simple rider on the saddle, tilted by lean.
    this.rider.position.set(0.1, 2.05, 0);
    this.riderBody = new THREE.Mesh(this.box(0.42, 0.85, 0.42), mats.std({ color: 0x2f6fd8, roughness: 0.8 }));
    this.riderBody.position.y = 0.42; this.rider.add(this.riderBody);
    const hat = new THREE.Mesh(this.box(0.5, 0.12, 0.5), mats.std({ color: 0xc9a227, roughness: 0.7 }));
    hat.position.y = 0.92; this.rider.add(hat);
    this.rider.visible = false;
    this.bull.add(this.rider);
    this.group.add(this.bull);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private paintRings() {
    _m.makeTranslation(CX, this.gy + 0.06, CZ); this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _c.setHex(this.riding ? 0xff5030 : 0xff8a3c));
    _m.makeTranslation(CX, this.gy + 0.06, CZ + 13); this.rings.setMatrixAt(1, _m);
    this.rings.setColorAt(1, _c.setHex(0xffd23f));
    _m.makeTranslation(this.bull.position.x + this.buckDir * 2.2, this.gy + 0.06, this.bull.position.z);
    this.rings.setMatrixAt(2, _m);
    this.rings.setColorAt(2, _c.setHex(this.phase === 'tele' ? (this.buckPower >= 3 ? 0xff2222 : 0xffc833) : 0x3cdc5a));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRide() {
    if (this.riding || this.lockout > 0 || !this.open()) return;
    const p = this.game.player?.position;
    if (!p || this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 400) return;
    this.riding = true;
    this.cycles = 0; this.timeLeft = RIDE_S; this.stability = 100;
    this.lean = 0; this.leanV = 0; this.tickAcc = 0;
    this.nextBuck();
    this.rider.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'rodeo-stay-on', text: 'Stay on for 4 bucks' });
    this.game.hud.toast('RODEO', `Stay on ${NEED_CYCLES} bucks - lean into the kick`);
    this.paintRings();
  }

  private nextBuck() {
    this.phase = 'tele';
    this.buckDir = Math.random() < 0.5 ? -1 : 1;
    this.buckPower = this.cycles >= 2 && Math.random() < 0.4 ? 3 : 1 + (Math.random() < 0.45 ? 1 : 0);
    this.phaseT = 0.75 + Math.random() * 0.4;
    this.buckResolved = false;
    this.paintRings();
  }

  private stopRide(kind: 'win' | 'early' | 'thrown' | 'time', silent = false) {
    if (!this.riding) return;
    this.riding = false;
    this.rider.visible = false;
    this.lockout = LOCKOUT_S;
    this.phase = 'rest'; this.phaseT = 0;
    if (kind === 'win') {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'rodeo stay-on' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rodeo-stay-on' });
      if (!silent) this.game.hud.toast('STAYED ON!', `+${PAY.big} dollars - 4 bucks`);
    } else if (kind === 'early') {
      const pay = this.cycles * PAY.petty;
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'early rodeo exit' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'rodeo-stay-on' });
      if (!silent) this.game.hud.toast('EARLY EXIT', pay > 0 ? `+${pay} dollars - only ${this.cycles} bucks` : 'Jumped off before the first buck');
    } else if (kind === 'thrown') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rodeo-stay-on' });
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      if (!silent) this.game.hud.toast('THROWN!', 'Bad buck - back in 10 s');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rodeo-stay-on' });
      if (!silent) this.game.hud.toast('TIME UP', 'The bull waits 10 s');
    }
    this.paintRings();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (this.lockout > 0) this.lockout -= d;
    // 1 Hz weather read (G2): rain slips the buck, wind shoves the rider.
    this.wxAcc += d;
    if (this.wxAcc >= 1) {
      this.wxAcc = 0;
      try { this.raining = (this.game as any).weather?.raining === true; } catch { this.raining = false; }
      const w = (this.game as any).weather?.wind;
      this.gust = w ? Math.max(-1, Math.min(1, (w.x as number) * 0.2)) : 0;
    }
    if (!this.riding) {
      this.idleT += d;
      this.bull.position.set(CX, this.gy + Math.sin(this.idleT * 1.4) * 0.03, CZ);
      this.bull.rotation.set(0, Math.sin(this.idleT * 0.4) * 0.25, 0);
      this.head.rotation.set(Math.sin(this.idleT * 1.1) * 0.1, Math.sin(this.idleT * 0.7) * 0.3, 0);
      this.tail.rotation.x = Math.sin(this.idleT * 2.2) * 0.4;
      for (let i = 0; i < 4; i++) this.legs[i].rotation.x = Math.sin(this.idleT * 1.4 + i * 1.7) * 0.04;
      this.offerStart();
      const p = this.game.player?.position;
      if (this.open() && p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196 && !this.game.player.vehicle) {
        this.setHud(`RODEO - ride ${NEED_CYCLES} bucks for ${PAY.big} dollars`);
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.stepRide(d);
  }

  private offerStart() {
    if (!this.open() || this.lockout > 0) return;
    const p = this.game.player?.position;
    if (!p || this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 100) return;
    (this.game as any).interact?.offer({
      id: 'rodeo-start', x: CX, y: this.gy + 1, z: CZ, r: 10, priority: 3,
      label: `Ride the bull - ${NEED_CYCLES} bucks pays ${PAY.big} dollars`,
      act: () => this.startRide(),
    });
  }

  private stepRide(d: number) {
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stopRide('time'); return; }
    this.phaseT -= d;
    if (this.phase === 'tele' && this.phaseT <= 0) {
      this.phase = 'buck'; this.phaseT = 0.38; this.buckResolved = false; this.paintRings();
    } else if (this.phase === 'buck' && this.phaseT <= 0) {
      this.resolveBuck();
    } else if (this.phase === 'rest' && this.phaseT <= 0) {
      this.nextBuck();
    }
    // 10 Hz buck check, only in a ride.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      const axis = this.game.input?.axis ? this.game.input.axis('KeyA', 'KeyD') : 0;
      const slip = this.raining ? 1.3 : 1;
      if (this.phase === 'buck') {
        const into = Math.sign(axis) === this.buckDir && Math.abs(axis) > 0.35;
        if (into) { this.leanV -= this.buckDir * 1.3; this.stability = Math.min(100, this.stability + 1.5); }
        else { this.leanV += this.buckDir * this.buckPower * 0.38 * slip; this.stability -= this.buckPower * 2.2 * slip; }
      } else {
        this.leanV += (axis * 4 - this.lean * 3 + this.gust) * 0.1;
      }
      this.lean += this.leanV * 0.1;
      this.leanV *= 0.82;
      if (this.stability <= 0 || Math.abs(this.lean) > 1.05) { this.stopRide('thrown'); return; }
    }
    // Bull orbits the arena; the rider leans with the buck.
    this.orbit += d * 0.7;
    const bx = CX + Math.sin(this.orbit) * RIDE_R, bz = CZ + Math.cos(this.orbit) * RIDE_R;
    const hop = this.phase === 'buck' ? Math.abs(Math.sin((0.38 - Math.max(0, this.phaseT)) * 14)) * 0.35 * this.buckPower : 0;
    this.bull.position.set(bx, gyOf(this.game, bx, bz, this.gy) + hop, bz);
    this.bull.rotation.y = this.orbit + Math.PI / 2;
    this.bull.rotation.x = this.phase === 'buck' ? Math.sin((0.38 - Math.max(0, this.phaseT)) * 14) * 0.22 * this.buckPower : 0;
    this.head.rotation.y = this.phase === 'tele' ? this.buckDir * 0.55 : 0;
    this.head.rotation.x = this.phase === 'tele' ? -0.25 : this.phase === 'buck' ? 0.35 : 0;
    for (let i = 0; i < 4; i++) {
      const kick = this.phase === 'buck' ? Math.sin((0.38 - Math.max(0, this.phaseT)) * 14) * 0.6 * this.buckPower : 0;
      this.legs[i].rotation.x = kick * (i % 2 === 0 ? 1 : -1) + Math.sin(this.orbit * 3 + i * 1.6) * 0.12;
    }
    this.tail.rotation.x = Math.sin(this.orbit * 5) * 0.5;
    this.rider.rotation.z = -this.lean * 0.55;
    this.rider.rotation.x = this.phase === 'buck' ? -0.25 : 0;
    this.riderBody.rotation.z = -this.lean * 0.3;
    // Pin the player on the saddle.
    const p = this.game.player?.position;
    if (p) { p.x = bx; p.y = this.bull.position.y + 1.6; p.z = bz; }
    // Choose your exit before the next kick lands.
    (this.game as any).interact?.offer({
      id: 'rodeo-exit', x: bx, y: this.bull.position.y + 1, z: bz, r: 25, priority: 5,
      label: `Jump off - bank ${this.cycles * PAY.petty} dollars`,
      act: () => this.stopRide('early'),
    });
    const side = this.buckDir < 0 ? 'LEFT' : 'RIGHT';
    const hint = this.phase === 'tele' ? (this.buckPower >= 3 ? `BAD BUCK - LEAN ${side}!` : `LEAN ${side} - kick coming`) :
      this.phase === 'buck' ? `BUCK! ${side}` : 'Ready...';
    this.setHud(`BUCK ${this.cycles}/${NEED_CYCLES} - ${hint} - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);
    const ringKey = `${this.phase}|${this.buckDir}|${this.buckPower}|${this.riding}`;
    if (ringKey !== this.lastRingState) { this.lastRingState = ringKey; this.paintRings(); }
  }

  private resolveBuck() {
    this.phase = 'rest'; this.phaseT = 0.45;
    const leanOk = Math.abs(this.lean) <= 0.85 && this.stability > 15;
    if (leanOk) {
      this.cycles++;
      this.stability = Math.min(100, this.stability + 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
      if (this.cycles >= NEED_CYCLES) { this.stopRide('win'); return; }
    } else {
      this.stopRide('thrown'); return;
    }
    this.paintRings();
  }

  debug() {
    return {
      active: this.riding, visible: this.group.visible, cycles: this.cycles,
      stability: Math.round(this.stability), open: this.open(),
      raining: this.raining, lean: Number(this.lean.toFixed(2)),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.riding) { this.riding = false; this.rider.visible = false; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.rings?.dispose();
    this.hud?.remove();
    delete (this.game as any).rodeoStayOn;
  }
}
