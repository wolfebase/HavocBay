/**
 * S1199 - Sky Lantern Getaway: light the sky, lose the tail.
 * 18:00-23:00, from your car near (0, 205): a 4-minute getaway with heat
 * pre-loaded (+200). Drive to 4 blipped lantern points in order and hold
 * to work 1 s at each to light one (+PAY.petty). Each lantern blinds the
 * nearest pursuing patrol car for 20 s (10 s if a patrol is within 10 m
 * when you light it) and drains wanted; finishing all 4 pays PAY.big.
 * One inst orb batch, at most 2 police cars, one blip, 1 Hz blind check.
 * Falls back to the (0, 205) anchor when SkyLanternParade is not loaded.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 0, CZ = 205;
const START = { x: 12, z: 205 }; // start ring on the pavement, 12 m east of the x = 0 street
const ROUND_T = 240, LANTERNS = 4, HOLD_T = 1;
const OPEN_H = 18, CLOSE_H = 23, NEAR = 340;
const BLIND_S = 20, BLIND_CLOSE_S = 10, CLOSE_M = 10, HEAT_DRAIN = 45;
const COLOURS = [0xff8a5a, 0xffd23f, 0xff5a8a, 0x7fe8ff];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

interface Spot { x: number; z: number; y: number; state: 'pending' | 'rising' | 'cruising'; rise: number; phase: number }
interface Patrol { car: Vehicle; blind: number }

export class SkyLanternGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private lanterns!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private halo: THREE.Mesh;
  private haloMat = mats.uniqueBasic({ color: 0xffc06a, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false });
  private blip: Blip = { x: CX, z: CZ, color: '#ffc06a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private lit = 0;
  private left = 0;
  private showLeft = 0;
  private spots: Spot[] = [];
  private patrols: Patrol[] = [];
  private acc1 = 0;
  private _m = new THREE.Matrix4();
  private _v = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).skyLanternGetaway = this;
    this.group.name = 'sky-lantern-getaway';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.lanterns = inst.batch('orb', LANTERNS, { owner: this.group });
    this.ring = inst.add('ring', { x: START.x, y: 0.08, z: START.z, scale: 3, color: 0xffc06a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffc06a, owner: this.group });
    this.beam.setVisible(false);
    this.halo = new THREE.Mesh(new THREE.SphereGeometry(1.4, 14, 10), this.haloMat);
    this.halo.name = 'sky-lantern-getaway-halo';
    this.halo.castShadow = false;
    this.halo.visible = false;
    this.group.add(this.halo);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-getaway'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    // Cart, banner poles and candle stumps on the x = 12 pavement strip (never in the x = 0 lanes).
    const px = 12;
    box(px, 0.6, CZ + 3.5, 1.1, 1.2, 3.4, 0x7a4a2a);
    box(px, 1.25, CZ + 3.5, 1.25, 0.08, 3.6, 0xffc06a);
    cyl(px, 0.35, CZ + 2.5, 0.28, 0.28, 0.7, 0x222222);
    cyl(px, 0.35, CZ + 4.5, 0.28, 0.28, 0.7, 0x222222);
    for (const dz of [-17, -1]) { // poles at z 188 and 204
      cyl(px, 2.1, CZ + dz, 0.09, 0.11, 4.2, 0x4f3520, 6);
      box(px, 4.35, CZ + dz, 0.5, 0.5, 0.5, 0xff8a5a);
    }
    box(px, 4.2, CZ - 9, 0.12, 0.9, 16.4, 0xffe9b0); // banner between the poles
    box(px, 4.2, CZ - 9, 0.14, 0.18, 16.4, 0xff5a3a);
    for (let i = 0; i < LANTERNS; i++) {
      const z = CZ - 15 + i * 2; // stumps at z 190, 192, 194, 196
      cyl(px, 0.35, z, 0.55, 0.65, 0.7, 0x8a5a34, 8);
      cyl(px, 0.85, z, 0.12, 0.12, 0.3, 0xffc06a, 6);
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }));
    mesh.name = 'sky-lantern-getaway-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private makeSpots(px: number, pz: number) {
    const base = Math.atan2(pz - CZ, px - CX);
    const defs: [number, number][] = [[50, 0.6], [75, -1.2], [60, 2.4], [85, 3.6]];
    this.spots = defs.map(([dist, da], i) => ({
      x: THREE.MathUtils.clamp(CX + Math.cos(base + da) * dist, -420, 420),
      z: THREE.MathUtils.clamp(CZ + Math.sin(base + da) * dist, -420, 420),
      y: 2, state: 'pending' as const, rise: 0, phase: i * 1.3,
    }));
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    const car = this.game.player.vehicle;
    if (!car || car.destroyed || !this.open()) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 110 * 110) return;
    this.makeSpots(p.x, p.z);
    this.idx = 0; this.lit = 0; this.left = ROUND_T; this.showLeft = 0; this.acc1 = 0;
    this.active = true;
    try { this.game.wanted.addHeat(200); } catch { /* heat is a bonus, not a gate */ }
    this.spawnPatrols();
    this.game.bus.emit('mission', { kind: 'start', id: 'sky-lantern-getaway', text: 'Light 4 sky lanterns in 4 minutes' });
    this.game.hud.toast('SKY LANTERN GETAWAY', `Heat +200 - light 4 lanterns in 4 minutes, finish +${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private spawnPatrols() {
    this.clearPatrols();
    const car = this.game.player.vehicle;
    if (!car) return;
    for (let i = 0; i < 2; i++) {
      try {
        const behind = this._v.set(0, 0, 1).applyQuaternion(car.quaternion).multiplyScalar(-26 - i * 18);
        const v = this.game.spawnVehicle('police', new THREE.Vector3(car.position.x + behind.x, 0.9, car.position.z + behind.z), car.yaw, 0x1a2a4a);
        v.driver = 'ai'; v.siren = true; v.input.handbrake = false;
        this.patrols.push({ car: v, blind: 0 });
      } catch { /* patrol is a bonus, not a gate */ }
    }
  }

  private clearPatrols() {
    for (const p of this.patrols) {
      if (!p.car.destroyed && this.game.player.vehicle !== p.car) {
        try { this.game.removeVehicle(p.car); } catch { /* already gone */ }
      }
    }
    this.patrols.length = 0;
  }

  private nearestPatrol(): Patrol | null {
    const p = this.game.player.position;
    let best: Patrol | null = null, bd = Infinity;
    for (const pat of this.patrols) {
      if (pat.car.destroyed) continue;
      const d = (pat.car.position.x - p.x) ** 2 + (pat.car.position.z - p.z) ** 2;
      if (d < bd) { bd = d; best = pat; }
    }
    return best;
  }

  private light() {
    if (!this.active) return;
    const s = this.spots[this.idx];
    if (!s || s.state !== 'pending') return;
    s.state = 'rising'; s.rise = 0; s.y = 2;
    this.lit++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sky lantern getaway' });
    try { this.game.wanted.addHeat(-HEAT_DRAIN); } catch { /* wanted optional */ }
    const pat = this.nearestPatrol();
    let blindNote = 'no patrol in reach';
    if (pat) {
      const close = Math.hypot(pat.car.position.x - this.game.player.position.x, pat.car.position.z - this.game.player.position.z) <= CLOSE_M;
      pat.blind = close ? BLIND_CLOSE_S : BLIND_S;
      pat.car.siren = false;
      blindNote = close ? `patrol BLINDED ${BLIND_CLOSE_S}s - too close, lost ${BLIND_S - BLIND_CLOSE_S}s of blind` : `patrol BLINDED ${BLIND_S}s`;
    }
    this.game.hud.toast(`LANTERN ${this.lit}/${LANTERNS}`, `+${PAY.petty} dollars - heat down - ${blindNote}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
  }

  private steerPatrol(pat: Patrol) {
    const v = pat.car;
    if (v.destroyed) return;
    if (pat.blind > 0) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; v.siren = false; return; }
    const pv = this.game.player.vehicle;
    if (!pv) return;
    const tx = pv.position.x - v.position.x, tz = pv.position.z - v.position.z;
    const dist = Math.hypot(tx, tz);
    const fwd = v.forward(this._v);
    const ang = Math.atan2(fwd.x * tz - fwd.z * tx, fwd.x * tx + fwd.z * tz);
    const vmax = dist > 60 ? 30 : dist > 22 ? 24 : 15;
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.7 : 1;
    if (throttle < 0) v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    else v.input.steer = THREE.MathUtils.clamp(ang * 2.2, -1, 1);
    if (v.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 8) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = false;
    v.siren = true;
  }

  private blindTick() {
    for (let i = this.patrols.length - 1; i >= 0; i--) {
      const pat = this.patrols[i];
      if (pat.car.destroyed) { this.patrols.splice(i, 1); continue; }
      if (pat.blind > 0) {
        pat.blind = Math.max(0, pat.blind - 1);
        if (pat.blind === 0) { pat.car.input.handbrake = false; this.game.hud.toast('PATROL RECOVERED', 'A patrol car is moving again'); }
      }
    }
    // Keep the tail at two cars while the getaway runs.
    if (this.active && this.patrols.length < 2 && this.game.player.vehicle) {
      try {
        const car = this.game.player.vehicle;
        const behind = this._v.set(0, 0, 1).applyQuaternion(car.quaternion).multiplyScalar(-30);
        const v = this.game.spawnVehicle('police', new THREE.Vector3(car.position.x + behind.x, 0.9, car.position.z + behind.z), car.yaw, 0x1a2a4a);
        v.driver = 'ai'; v.siren = true; v.input.handbrake = false;
        this.patrols.push({ car: v, blind: 0 });
      } catch { /* keep going without a replacement */ }
    }
  }

  private syncLanterns(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < LANTERNS; i++) {
      const s = this.spots[i];
      if (!s || s.state === 'pending') { this._m.makeScale(0.001, 0.001, 0.001); this.lanterns.setMatrixAt(i, this._m); continue; }
      if (s.state === 'rising') {
        s.rise += dt;
        s.y = 2 + Math.min(1, s.rise / 3.5) * 22;
        if (s.rise > 3.5) { s.state = 'cruising'; if (i === this.idx) this.advance(); }
      }
      const scale = 0.95;
      this._m.makeTranslation(s.x, s.y, s.z).scale(new THREE.Vector3(scale, scale * 1.25, scale));
      this.lanterns.setMatrixAt(i, this._m);
      this._c.setHex(COLOURS[i % COLOURS.length]);
      this.lanterns.setColorAt(i, this._c);
    }
    this.lanterns.visible = true;
    this.lanterns.count = LANTERNS;
    const cur = this.spots[this.lit - 1];
    if (cur && cur.state !== 'pending' && (this.active || this.showLeft > 0)) {
      this.halo.visible = true;
      this.halo.position.set(cur.x, cur.y, cur.z);
      this.halo.scale.setScalar(1 + Math.sin(t * 5) * 0.15);
      this.haloMat.opacity = 0.28 + Math.sin(t * 6) * 0.1;
      this.haloMat.color.setHex(0xffc06a);
    } else this.halo.visible = false;
  }

  private advance() {
    this.idx++;
    if (this.idx >= LANTERNS) this.finish();
  }

  private finish() {
    this.active = false;
    this.showLeft = 25;
    this.clearPatrols();
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'sky lantern getaway complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sky-lantern-getaway', text: `All 4 lanterns lit - +${PAY.big} dollars` });
    this.game.hud.toast('SKY LIT!', `All 4 lanterns flying - banked +${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.7);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearPatrols();
    this.setHud('');
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sky-lantern-getaway', text: why });
      this.game.hud.toast('GETAWAY LOST', why);
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = Math.floor(this.game.gfx.timeOfDay);

    if (!this.active) {
      this.beam.setVisible(false);
      this.ring.set(START.x, 0.08, START.z, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffc06a : 0x5a6a72);
      this.ring.setVisible(true);
      if (this.showLeft > 0) { this.showLeft -= dt; this.syncLanterns(dt); }
      else { this.lanterns.visible = false; this.halo.visible = false; }
      this.blip.x = START.x; this.blip.z = START.z; this.blip.color = '#ffc06a'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (this.open() && !this.game.dead && this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 110 * 110) {
        (this.game as any).interact?.offer({
          id: 'sky-lantern-getaway-start', x: p.x, y: 1, z: p.z, r: 8, priority: 5, vehicleOk: true,
          label: `Sky Lantern Getaway - 4 lanterns, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `SKY LANTERN GETAWAY - drive to light 4 lanterns, each ${PAY.petty} dollars, finish ${PAY.big} dollars`
        : `SKY LANTERN GETAWAY - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${hour}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on lantern ${this.idx + 1} of ${LANTERNS}`); return; }
    const car = this.game.player.vehicle;
    if (!car || car.destroyed || this.game.dead) { this.end(false, 'You left the car mid-getaway'); return; }
    const s = this.spots[this.idx];
    if (!s) { this.end(false, 'No lanterns left'); return; }

    this.acc1 += dt;
    if (this.acc1 >= 1) { this.acc1 = 0; this.blindTick(); }
    for (const pat of this.patrols) this.steerPatrol(pat);
    this.syncLanterns(dt);
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(s.x, 0.08, s.z, pulse);
    this.ring.setColor(0xffc06a);
    this.ring.setVisible(true);
    this.beam.setTRS(s.x, 0, s.z, 1.5, 14, 1.5, 0);
    this.beam.setColor(0xffc06a);
    this.beam.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffc06a'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'sky-lantern-getaway-light', x: s.x, y: 1.4, z: s.z, r: 10, priority: 5, hold: HOLD_T, vehicleOk: true,
        label: `Light lantern ${this.idx + 1}/${LANTERNS} - hold to work, +${PAY.petty} dollars, blinds a patrol`,
        act: () => this.light(),
      });
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    let blind = 0; for (const q of this.patrols) if (q.blind > blind) blind = q.blind;
    this.setHud(`GETAWAY ${this.lit}/${LANTERNS} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m - blind ${Math.ceil(blind)}s - heat ${this.game.wanted.level}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, lit: this.lit, idx: this.idx,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      patrols: this.patrols.filter((q) => !q.car.destroyed).length,
      open: this.open(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPatrols();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.lanterns.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.haloMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.halo.geometry) m.geometry.dispose(); });
    this.halo.geometry.dispose();
    delete (this.game as any).skyLanternGetaway;
  }
}
