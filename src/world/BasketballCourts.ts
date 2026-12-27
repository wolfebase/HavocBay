/**
 * S3831 - Neon Strip Basketball Courts: the Light Sweep.
 * One lit court at block centre (205, 41), ground y 0, flat. The floodlight
 * beam is the referee: a hoop only counts while the sweeping beam crosses
 * its key, so you shoot on the sweep, not on a timer.
 * Start at the ball rack for PAY.petty: a 150-second pickup game. Hold 1 s
 * to shoot only while the beam crosses your hoop; a dark shot costs 10 s.
 * 6 clean hoops pay PAY.job. At rest: the pink HOOPS neon and one small ring.
 * Show spot: 192,2,41,20,205,2,41.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 205, CZ = 41;
const HOOPS = [
  { x: CX, z: 34.3, name: 'north' },
  { x: CX, z: 47.7, name: 'south' },
];
const RACK = { x: CX, z: 31.4 };
const GAME_T = 150, TARGET = 6, SHOOT_RANGE = 8.5;
const BEAM_PERIOD = 7, BEAM_AMPLITUDE = 7.5, LIT_DIST = 2.2;
const PINK = 0xff2e9e, CYAN = 0x22d3ee, WHITE = 0xf4f2ea, ASPHALT = 0x2e3138;
const SLAB = 0x454a52, WARM = 0xffd98a, DARK = 0x22303a, ORANGE = 0xe0561c;
const NEAR = 300;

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

export class BasketballCourts implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private disposed = false;
  private group = new THREE.Group();
  private kitMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide });
  private glowMat = mats.unique({ color: 0xfff2cc, emissive: 0xffe9b0, emissiveIntensity: 1, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  private kit: THREE.Mesh | null = null;
  private beam: THREE.Mesh | null = null;
  private beamGeo: THREE.PlaneGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private ballGeo: THREE.BufferGeometry | null = null;
  private ball: THREE.Mesh | null = null;
  private lastGroupVisible = true;
  private lastBeamZ = NaN;
  private lastBallX = NaN;
  private lastBallY = NaN;
  private lastBallZ = NaN;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private ring!: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private playing = false;
  private timeLeft = GAME_T;
  private score = 0;
  private beamZ = CZ;
  private litHoop = -1;
  private flightT = -1;
  private flightFrom = new THREE.Vector3();
  private flightTo = new THREE.Vector3();
  private lastGlow = -1;
  private blipRack: Blip = { x: RACK.x, z: RACK.z, color: '#ff2e9e', size: 1.4 };

  constructor(private game: Game) {
    (game as any).basketball = this;
    this.group.name = 'basketball-courts';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 19px Rajdhani,sans-serif;letter-spacing:2px;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.buildKit();
    this.buildBeam();
    this.buildBall();
    this.ring = inst.add('ring', { x: RACK.x, y: 0.08, z: RACK.z, scale: 2.4, color: PINK, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: 32.1, text: 'HOOPS', color: PINK });
    props.add(this.group, 'lamp', { x: CX + 8.4, z: CZ + 9.4 });
    props.add(this.group, 'barrier', { x: 196.4, z: 50.4, rotY: 0.2 });
    props.add(this.group, 'cones', { x: 213.6, z: 31.6, rotY: -0.3 });
    props.add(this.group, 'stall', { x: 213.6, z: 45, rotY: -Math.PI / 2, text: 'SNACKS', color: PINK });
    game.gfx.scene.add(this.group);
    try {
      const v = game.spawnVehicle('sedan', new THREE.Vector3(192, 0.9, 29.5), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true; this.car = v;
    } catch { /* car optional */ }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'basketball', name: 'HOOPS', glyph: 'H', bg: '#8e1160',
        rows: () => [
          { t: 'Light Sweep', s: this.playing ? `${this.score}/${TARGET} - ${Math.ceil(this.timeLeft)}s left` : `${PAY.petty} dollars - ${TARGET} lit hoops in 150 seconds`, c: '#ff2e9e' },
          { t: this.playing ? 'Game live - shoot on the beam' : 'Start at the ball rack', s: this.playing ? 'A dark shot costs 10 seconds' : 'North side of the court', act: () => this.startGame() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(15.4, 0.5, 17.4), CX, -0.2, CZ, 0, 0, 0, SLAB));
    parts.push(part(new THREE.PlaneGeometry(14, 16).rotateX(-Math.PI / 2), CX, 0.12, CZ, 0, 0, 0, ASPHALT));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.BoxGeometry(14, 0.03, 0.14), CX, 0.16, CZ + s * 8, 0, 0, 0, CYAN));
      parts.push(part(new THREE.BoxGeometry(0.14, 0.03, 16), CX + s * 7, 0.16, CZ, 0, 0, 0, CYAN));
      parts.push(part(new THREE.BoxGeometry(13.4, 0.03, 0.09), CX, 0.17, CZ + s * 7.5, 0, 0, 0, WHITE));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.03, 15), CX + s * 6.5, 0.17, CZ, 0, 0, 0, WHITE));
      // key + three-point arc at each end
      parts.push(part(new THREE.PlaneGeometry(3.6, 5.4).rotateX(-Math.PI / 2), CX, 0.17, CZ + s * 5.3, 0, 0, 0, 0x174a54));
      parts.push(part(new THREE.BoxGeometry(3.6, 0.03, 0.09), CX, 0.18, CZ + s * 2.6, 0, 0, 0, CYAN));
      parts.push(part(new THREE.RingGeometry(5.9, 6.02, 32, 1, s > 0 ? Math.PI : 0, Math.PI).rotateX(-Math.PI / 2), CX, 0.17, CZ + s * 7.6, 0, 0, 0, WHITE));
      const hz = CZ + s * 6.7, pz = CZ + s * 7.55;
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 3.6, 10), CX, 1.8, pz, 0, 0, 0, DARK));
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.22, 1.6, 12), CX, 0.8, pz, 0, 0, 0, CYAN));
      parts.push(part(new THREE.BoxGeometry(1.8, 0.1, 0.1), CX, 3.6, CZ + s * 7.0, 0, 0, 0, DARK));
      parts.push(part(new THREE.BoxGeometry(1.8, 1.05, 0.05), CX, 3.42, hz + s * 0.32, 0, 0, 0, 0xe9eef0));
      parts.push(part(new THREE.TorusGeometry(0.24, 0.02, 8, 24).rotateX(Math.PI / 2), CX, 3.05, hz, 0, 0, 0, ORANGE));
      parts.push(part(new THREE.BoxGeometry(0.08, 0.08, 0.7), CX, 3.55, (hz + pz) / 2, 0, 0, 0, DARK));
    }
    parts.push(part(new THREE.BoxGeometry(14, 0.03, 0.09), CX, 0.17, CZ, 0, 0, 0, WHITE));
    parts.push(part(new THREE.RingGeometry(1.9, 2.02, 40).rotateX(-Math.PI / 2), CX, 0.17, CZ, 0, 0, 0, CYAN));
    parts.push(part(new THREE.RingGeometry(0, 1.9, 40).rotateX(-Math.PI / 2), CX, 0.16, CZ, 0, 0, 0, 0x3a414c));
    // court front (north, facing -z): pink panels, white trim, dark posts, canopy
    parts.push(part(new THREE.BoxGeometry(14, 3.0, 0.18), CX, 1.5, 32.3, 0, 0, 0, PINK));
    parts.push(part(new THREE.BoxGeometry(14.3, 0.22, 0.24), CX, 3.05, 32.3, 0, 0, 0, WHITE));
    parts.push(part(new THREE.BoxGeometry(14.3, 0.14, 0.24), CX, 0.22, 32.3, 0, 0, 0, WHITE));
    for (const px of [198.6, 201.5, 208.5, 211.4]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 4.4, 10), px, 2.2, 32.4, 0, 0, 0, DARK));
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 4.4, 10), px, 2.2, 35.0, 0, 0, 0, DARK));
    }
    parts.push(part(new THREE.BoxGeometry(15, 0.18, 3.4), CX, 4.5, 33.7, -0.14, 0, 0, PINK));
    parts.push(part(new THREE.BoxGeometry(15, 0.12, 0.3), CX, 4.32, 32.1, 0, 0, 0, WHITE));
    // ball rack, north side
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 0.5), RACK.x, 0.55, RACK.z - 0.4, 0, 0, 0, 0x2f6b4f));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.08, 0.45), RACK.x, 1.42, RACK.z - 0.4, 0, 0, 0, 0x24503c));
    for (let i = -2; i <= 2; i++) parts.push(part(new THREE.SphereGeometry(0.12, 10, 8), RACK.x + i * 0.42, 1.18, RACK.z - 0.4, 0, 0, 0, i % 2 ? 0xff7a1a : 0xe23b2e));
    // Floodlights folded into the kit: base, mast, crossbar and tilted heads.
    this.floodlight(parts, 197, 32, Math.atan2(CX - 197, CZ - 32));
    this.floodlight(parts, 213, 50, Math.atan2(CX - 213, CZ - 50));
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.kit = new THREE.Mesh(geo, this.kitMat);
    this.kit.name = 'basketball-kit';
    this.kit.castShadow = false; this.kit.receiveShadow = true;
    this.group.add(this.kit);
  }

  private floodlight(parts: THREE.BufferGeometry[], x: number, z: number, ry: number) {
    const c = Math.cos(ry), s = Math.sin(ry);
    const at = (lx: number, lz: number) => [x + lx * c + lz * s, z - lx * s + lz * c] as const;
    parts.push(part(new THREE.BoxGeometry(1.1, 0.8, 1.9), x, 0.85, z, 0, ry, 0, WARM));
    parts.push(part(new THREE.BoxGeometry(1.12, 0.1, 1.92), x, 0.72, z, 0, ry, 0, DARK));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.12, 1.8), x, 0.42, z, 0, ry, 0, SLAB));
    const [mx, mz] = at(0, -0.55);
    parts.push(part(new THREE.CylinderGeometry(0.085, 0.085, 5.6, 10), mx, 3.2, mz, 0, 0, 0, SLAB));
    parts.push(part(new THREE.BoxGeometry(1.9, 0.09, 0.09), mx, 5.9, mz, 0, ry, 0, SLAB));
    for (const y of [5.5, 6.05]) for (const lx of [-0.52, 0.52]) {
      const [hx, hz] = at(lx, -0.4);
      parts.push(part(new THREE.BoxGeometry(0.72, 0.42, 0.18), hx, y, hz, 0.3, ry, 0, DARK));
    }
  }

  private buildBeam() {
    // The sweep: one translucent sheet across the court, sliding in z between
    // the two keys, plus the score lamp and the two floodlight head orbs -
    // all on the one unique emissive material.
    this.beamGeo = new THREE.PlaneGeometry(14, 4.2);
    this.beam = new THREE.Mesh(this.beamGeo, this.glowMat);
    this.beam.name = 'light-sweep-beam';
    this.beam.position.set(CX, 2.1, CZ);
    this.beam.renderOrder = 3;
    this.group.add(this.beam);
    // Score lamp + both floodlight orbs: one merged mesh on the glow material.
    const orbs: THREE.BufferGeometry[] = [];
    for (const [x, y, z] of [[CX, 4.7, 32.4], [197, 6.1, 32], [213, 6.1, 50]] as const) {
      const s = new THREE.SphereGeometry(0.26, 12, 10); s.translate(x, y, z); orbs.push(s);
    }
    const merged = mergeGeometries(orbs, false);
    orbs.forEach((o) => o.dispose());
    if (merged) { this.glowGeo = merged; this.group.add(new THREE.Mesh(merged, this.glowMat)); }
  }

  private buildBall() {
    this.ballGeo = tint(new THREE.SphereGeometry(0.12, 12, 10).toNonIndexed(), 0xd9671e);
    this.ball = new THREE.Mesh(this.ballGeo, this.kitMat);
    this.ball.name = 'light-sweep-ball';
    this.ball.visible = false;
    this.group.add(this.ball);
  }

  private isLit(i: number): boolean {
    return Math.abs(this.beamZ - HOOPS[i].z) <= LIT_DIST;
  }

  private startGame() {
    if (this.playing) return;
    if (!charge(this.game, PAY.petty, 'Light Sweep Hoops')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the Light Sweep`); return; }
    this.playing = true; this.timeLeft = GAME_T; this.score = 0; this.flightT = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'light-sweep', text: 'Light Sweep - shoot only while the beam crosses the key' });
    this.game.bus.emit('toast', { big: 'LIGHT SWEEP', small: `${TARGET} clean hoops in 150 seconds pays ${PAY.job} dollars - dark shot costs 10 seconds` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.setHud(`HOOPS 0/${TARGET} - 2:30 - shoot on the beam`);
  }

  private endGame(ok: boolean) {
    this.playing = false; this.flightT = -1;
    if (this.ball) this.ball.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'light-sweep' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Light Sweep hoops' });
      this.game.bus.emit('toast', { big: 'SIX CLEAN HOOPS - PAID', small: `+${PAY.job} dollars` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('toast', { big: 'TIME UP', small: `Light Sweep - ${this.score}/${TARGET} clean hoops` });
    }
    this.setHud('');
  }

  private shootAt(i: number) {
    if (!this.playing || this.flightT >= 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - HOOPS[i].x, p.z - HOOPS[i].z) > SHOOT_RANGE) return;
    if (!this.isLit(i)) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.bus.emit('toast', { big: 'DARK SHOT', small: '-10 seconds - wait for the beam to cross the key' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.endGame(false);
      return;
    }
    this.flightT = 0;
    this.flightFrom.set(p.x, p.y + 2, p.z);
    this.flightTo.set(HOOPS[i].x, 3.05, HOOPS[i].z);
    if (this.ball) this.ball.visible = true;
    this.game.shake += 0.001;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(HOOPS[i].x, 1, HOOPS[i].z) });
  }

  private resolveShot() {
    this.flightT = -1;
    if (this.ball) this.ball.visible = false;
    this.score++;
    this.game.bus.emit('toast', { big: `CLEAN HOOP ${this.score}/${TARGET}`, small: this.score >= TARGET ? 'Light Sweep - paid!' : 'Beam is moving - shoot on the sweep' });
    if (this.score >= TARGET) this.endGame(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) { if (this.lastGroupVisible && !this.playing) { this.lastGroupVisible = false; this.group.visible = false; } return; }
    if (this.disposed || dt <= 0) return;
    if (!this.lastGroupVisible) { this.lastGroupVisible = true; this.group.visible = true; }
    const g = this.game;
    // Beam sweeps sinusoidally between the two keys: slow at each hoop, fast
    // through the middle, so a 1 s hold can land on either hoop.
    this.beamZ = CZ + BEAM_AMPLITUDE * Math.sin(g.time * (Math.PI * 2 / BEAM_PERIOD));
    if (this.beam && Math.abs(this.beamZ - this.lastBeamZ) > 0.001) { this.lastBeamZ = this.beamZ; this.beam.position.z = this.beamZ; }
    let lit = -1;
    for (let i = 0; i < HOOPS.length; i++) if (this.isLit(i)) lit = i;
    if (lit !== this.litHoop) {
      this.litHoop = lit;
      if (lit >= 0) this.ring.set(HOOPS[lit].x, 0.08, HOOPS[lit].z, 2.4);
      else if (!this.playing) this.ring.set(RACK.x, 0.08, RACK.z, 2.4);
    }
    const glow = 0.75 + g.gfx.night * 1.3 + Math.sin(g.time * 2.4) * 0.12 + (lit >= 0 ? 0.35 : 0);
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    if (this.playing) {
      this.timeLeft -= dt;
      if (this.flightT >= 0 && this.ball) {
        this.flightT += dt / 0.6;
        const u = Math.min(1, this.flightT);
        const bx = THREE.MathUtils.lerp(this.flightFrom.x, this.flightTo.x, u);
        const by = THREE.MathUtils.lerp(this.flightFrom.y, this.flightTo.y, u) + Math.sin(u * Math.PI) * 2.4;
        const bz = THREE.MathUtils.lerp(this.flightFrom.z, this.flightTo.z, u);
        if (bx !== this.lastBallX || by !== this.lastBallY || bz !== this.lastBallZ) { this.lastBallX = bx; this.lastBallY = by; this.lastBallZ = bz; this.ball.position.set(bx, by, bz); }
        if (this.flightT >= 1) this.resolveShot();
      }
      if (this.timeLeft <= 0) { this.endGame(false); }
      else {
        const left = Math.max(0, Math.ceil(this.timeLeft));
        const litName = lit >= 0 ? `beam on the ${HOOPS[lit].name} key` : 'beam between keys';
        this.setHud(`HOOPS ${this.score}/${TARGET} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} - ${litName}`);
      }
    }
    g.frameBlips.push(this.blipRack);
    if (g.player.vehicle || g.dead) return;
    const p = g.player.position;
    if (!this.playing) {
      if (Math.hypot(p.x - RACK.x, p.z - RACK.z) < 4) (this.game as any).interact?.offer({
        id: 'light-sweep-start', x: RACK.x, y: 1.2, z: RACK.z, r: 4, priority: 4,
        label: `Light Sweep - ${PAY.petty} dollars, ${TARGET} hoops in 150 seconds`,
        act: () => this.startGame(),
      });
    } else if (this.flightT < 0) {
      for (let i = 0; i < HOOPS.length; i++) {
        const h = HOOPS[i];
        if (Math.hypot(p.x - h.x, p.z - h.z) < SHOOT_RANGE) (this.game as any).interact?.offer({
          id: `light-sweep-${i}`, x: h.x, y: 1.2, z: h.z, r: SHOOT_RANGE, priority: 5, hold: 1,
          label: this.isLit(i) ? `Hold to shoot the ${h.name} hoop - beam is on it` : `Hold to shoot the ${h.name} hoop - dark costs 10 seconds`,
          act: () => this.shootAt(i),
        });
      }
    }
  }

  busy(): boolean { return this.playing; }

  debug() {
    return { active: this.playing, visible: this.group.visible, score: this.score, timeLeft: +this.timeLeft.toFixed(1), beamZ: +this.beamZ.toFixed(2), litHoop: this.litHoop >= 0 ? HOOPS[this.litHoop].name : 'none' };
  }

  dispose() {
    this.disposed = true;
    this.playing = false;
    try { this.ring.remove(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.kit?.geometry.dispose();
    this.beamGeo?.dispose();
    this.glowGeo?.dispose();
    this.ballGeo?.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.glowMat.dispose();
    this.hud?.remove();
    delete (this.game as any).basketball;
  }
}
